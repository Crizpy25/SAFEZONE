import bcrypt from 'https://esm.sh/bcryptjs@2.4.3';
import { errorJson, json, optionsResponse } from '../_shared/cors.ts';
import { requireAdmin } from '../_shared/supabase.ts';

function text(value: unknown, max = 255) {
    return String(value ?? '').trim().slice(0, max);
}

function safeAccount(account: Record<string, unknown>) {
    return {
        id: account.id,
        fullname: account.fullname,
        email: account.email,
        username: account.username,
        role: account.role,
        is_active: account.is_active,
        is_online: account.is_online,
        is_logged_in: account.is_logged_in,
        call_status: account.call_status,
        auth_user_id: account.auth_user_id,
        created_at: account.created_at,
        last_login: account.last_login,
        last_seen: account.last_seen
    };
}

async function logAccountActivity(access: any, action: string, description: string, targetId: unknown, oldValues: unknown, newValues: unknown) {
    try {
        await access.client.from('activity_logs').insert({
            actor_id: access.actor.id,
            actor_name: access.actor.fullname || access.actor.username || 'Admin',
            actor_role: 'admin',
            action,
            category: 'accounts',
            description,
            target_type: 'admin',
            target_id: targetId === null || targetId === undefined ? null : Number(targetId),
            old_values: oldValues || null,
            new_values: newValues || null
        });
    } catch (error) {
        console.error('[admin-dispatchers] activity log failed:', error);
    }
}

async function ensureUnique(client: any, field: 'username' | 'email', value: string, excludedId?: number) {
    let query = client.from('admins').select('id').eq(field, value).limit(1);
    if (excludedId !== undefined) query = query.neq('id', excludedId);
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    return Boolean(data);
}

async function createDispatcher(request: Request, access: any, payload: Record<string, unknown>) {
    const fullname = text(payload.fullname, 150);
    const email = text(payload.email, 255).toLowerCase();
    const username = text(payload.username, 80);
    const password = String(payload.password || '');

    if (!fullname || !email || !username || !password) return errorJson('Full name, email, username, and password are required.', 400, request);
    if (!/^\S+@\S+\.\S+$/.test(email)) return errorJson('Enter a valid email address.', 400, request);
    if (password.length < 6) return errorJson('Password must be at least 6 characters.', 400, request);
    if (password !== String(payload.confirmPassword || '')) return errorJson('Passwords do not match.', 400, request);
    if (await ensureUnique(access.client, 'username', username) || await ensureUnique(access.client, 'email', email)) {
        return errorJson('That username or email address is already in use.', 409, request);
    }

    const { data: authData, error: authError } = await access.client.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { fullname, username, role: 'dispatcher' }
    });
    if (authError || !authData?.user) {
        return errorJson(authError?.message || 'Unable to create the authentication account.', 400, request);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { data: account, error: accountError } = await access.client
        .from('admins')
        .insert({
            fullname,
            email,
            username,
            password: passwordHash,
            auth_user_id: authData.user.id,
            role: 'dispatcher',
            is_active: true,
            is_online: false,
            is_logged_in: false,
            call_status: 'offline',
            peer_id: null,
            last_seen: new Date().toISOString(),
            created_at: new Date().toISOString()
        })
        .select('id, fullname, email, username, role, is_active, is_online, is_logged_in, call_status, auth_user_id, created_at, last_login, last_seen')
        .maybeSingle();

    if (accountError || !account) {
        await access.client.auth.admin.deleteUser(authData.user.id);
        return errorJson(accountError?.message || 'Unable to save the dispatcher account.', 500, request);
    }

    await logAccountActivity(access, 'created', `Created dispatcher account ${username}.`, account.id, null, { fullname, email, username, role: 'dispatcher', is_active: true });
    return json({ account: safeAccount(account) }, 201, request);
}

async function updateDispatcher(request: Request, access: any, payload: Record<string, unknown>) {
    const id = Number(payload.id);
    if (!Number.isInteger(id)) return errorJson('A valid dispatcher account ID is required.', 400, request);

    const { data: existing, error: existingError } = await access.client
        .from('admins')
        .select('id, fullname, email, username, role, is_active, auth_user_id, is_online, is_logged_in, call_status')
        .eq('id', id)
        .maybeSingle();
    if (existingError) return errorJson('Unable to load the dispatcher account.', 500, request);
    if (!existing || String(existing.role || '').toLowerCase() !== 'dispatcher') return errorJson('Only dispatcher accounts can be managed here.', 404, request);

    const fullname = text(payload.fullname, 150);
    const email = text(payload.email, 255).toLowerCase();
    const username = text(payload.username, 80);
    const isActive = Boolean(payload.is_active);
    const password = String(payload.password || '');
    if (!fullname || !email || !username) return errorJson('Full name, email, and username are required.', 400, request);
    if (!/^\S+@\S+\.\S+$/.test(email)) return errorJson('Enter a valid email address.', 400, request);
    if (password && password.length < 6) return errorJson('Password must be at least 6 characters.', 400, request);
    if (password && password !== String(payload.confirmPassword || '')) return errorJson('Passwords do not match.', 400, request);
    if (await ensureUnique(access.client, 'username', username, id) || await ensureUnique(access.client, 'email', email, id)) {
        return errorJson('That username or email address is already in use.', 409, request);
    }

    if (existing.auth_user_id) {
        const authUpdate: Record<string, unknown> = { email, email_confirm: true, user_metadata: { fullname, username, role: 'dispatcher' } };
        if (password) authUpdate.password = password;
        const { error: authError } = await access.client.auth.admin.updateUserById(existing.auth_user_id, authUpdate);
        if (authError) return errorJson(authError.message || 'Unable to update the authentication account.', 400, request);
    }

    const updateData: Record<string, unknown> = {
        fullname,
        email,
        username,
        role: 'dispatcher',
        is_active: isActive,
        ...(isActive ? {} : { is_online: false, is_logged_in: false, call_status: 'offline', peer_id: null })
    };
    if (password) updateData.password = await bcrypt.hash(password, 10);

    const { data: account, error: updateError } = await access.client
        .from('admins')
        .update(updateData)
        .eq('id', id)
        .select('id, fullname, email, username, role, is_active, is_online, is_logged_in, call_status, auth_user_id, created_at, last_login, last_seen')
        .maybeSingle();
    if (updateError || !account) return errorJson(updateError?.message || 'Unable to update the dispatcher account.', 500, request);

    await logAccountActivity(access, 'updated', `Updated dispatcher account ${username}.`, id, { fullname: existing.fullname, email: existing.email, username: existing.username, is_active: existing.is_active }, { fullname, email, username, role: 'dispatcher', is_active: isActive, password_reset: Boolean(password) });
    return json({ account: safeAccount(account) }, 200, request);
}

Deno.serve(async (request) => {
    try {
        if (request.method === 'OPTIONS') return optionsResponse(request);
        const access = await requireAdmin(request);
        if (access.response) return access.response;

        if (request.method === 'GET') {
            const { data, error } = await access.client
                .from('admins')
                .select('id, fullname, email, username, role, is_active, is_online, is_logged_in, call_status, auth_user_id, created_at, last_login, last_seen')
                .eq('role', 'dispatcher')
                .order('fullname', { ascending: true });
            if (error) return errorJson('Unable to load dispatcher accounts.', 500, request);
            return json({ accounts: (data || []).map(safeAccount) }, 200, request);
        }

        if (request.method !== 'POST') return errorJson('Method not allowed.', 405, request);
        const payload = await request.json();
        if (payload.action === 'create') return await createDispatcher(request, access, payload);
        if (payload.action === 'update') return await updateDispatcher(request, access, payload);
        return errorJson('Unsupported account action.', 400, request);
    } catch (error) {
        console.error('[admin-dispatchers] unhandled error:', error);
        return errorJson('Unable to process dispatcher account request.', 500, request);
    }
});
