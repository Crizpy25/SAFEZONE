import bcrypt from 'https://esm.sh/bcryptjs@2.4.3';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { errorJson, json, optionsResponse } from '../_shared/cors.ts';
import { getServiceClient } from '../_shared/supabase.ts';

const WEBSITE_LOGIN_ROLES = ['admin', 'dispatcher'] as const;

function text(value: unknown, max = 255) {
    return String(value ?? '').trim().slice(0, max);
}

function staleSession(lastSeenValue: unknown) {
    if (!lastSeenValue) return true;
    const timestamp = new Date(String(lastSeenValue)).getTime();
    return Number.isNaN(timestamp) || Date.now() - timestamp > 24 * 60 * 60 * 1000;
}

async function login(request: Request) {
    let payload: Record<string, unknown>;
    try {
        payload = await request.json();
    } catch (_) {
        return errorJson('A JSON login payload is required.', 400, request);
    }

    const username = text(payload.username, 80);
    const password = String(payload.password || '');
    const requestedRole = text(payload.role, 30).toLowerCase();
    if (!username || !password || !WEBSITE_LOGIN_ROLES.includes(requestedRole as typeof WEBSITE_LOGIN_ROLES[number])) {
        return errorJson('Website login is available only for Admin and Dispatcher accounts.', 400, request);
    }

    const client = await getServiceClient();
    const { data: account, error: accountError } = await client
        .from('admins')
        .select('id, username, fullname, email, password, auth_user_id, role, is_active, is_online, is_logged_in, last_seen, last_login')
        .eq('username', username)
        .maybeSingle();
    if (accountError) return errorJson('Unable to verify the account.', 500, request);
    if (!account) return errorJson('Invalid username or password.', 401, request);

    const assignedRole = String(account.role || '').toLowerCase();
    if (!WEBSITE_LOGIN_ROLES.includes(assignedRole as typeof WEBSITE_LOGIN_ROLES[number])) {
        return errorJson('Responder accounts must sign in through the SAFEZONE mobile app.', 403, request);
    }
    if (assignedRole !== requestedRole) return errorJson(`Role mismatch: this account is assigned to ${assignedRole || 'no valid role'}.`, 403, request);
    if (account.is_active === false) return errorJson('This account is inactive. Contact an administrator.', 403, request);
    if ((account.is_online === true || account.is_logged_in === true) && !staleSession(account.last_seen || account.last_login)) {
        return errorJson('This account is already logged in.', 409, request);
    }

    const storedPassword = String(account.password || '');
    const passwordMatches = storedPassword.startsWith('$2')
        ? await bcrypt.compare(password, storedPassword)
        : password === storedPassword;
    if (!passwordMatches) return errorJson('Invalid username or password.', 401, request);

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    if (!supabaseUrl || !anonKey) return errorJson('Authentication service is not configured.', 500, request);

    let authUserId = account.auth_user_id;
    if (!authUserId) {
        const { data: usersData, error: usersError } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
        if (usersError) {
            console.error('[dispatcher-auth] unable to inspect Auth users:', usersError);
            return errorJson('Unable to create the authentication session.', 500, request);
        }
        const existingAuthUser = usersData?.users?.find(user => String(user.email || '').toLowerCase() === String(account.email || '').toLowerCase());
        if (existingAuthUser) {
            authUserId = existingAuthUser.id;
        } else {
            const { data: created, error: createError } = await client.auth.admin.createUser({
                email: account.email,
                password,
                email_confirm: true,
                user_metadata: { fullname: account.fullname, username: account.username, role: assignedRole }
            });
            if (createError || !created?.user) {
                console.error('[dispatcher-auth] Auth user creation failed:', createError);
                return errorJson(createError?.message || 'Unable to create the authentication session.', 500, request);
            }
            authUserId = created.user.id;
        }
        await client.from('admins').update({ auth_user_id: authUserId }).eq('id', account.id);
    } else {
        // Keep the existing custom-admin password and Supabase Auth password
        // synchronized after a successful legacy password verification.
        const { error: syncError } = await client.auth.admin.updateUserById(authUserId, {
            password,
            email: account.email,
            email_confirm: true,
            user_metadata: { fullname: account.fullname, username: account.username, role: assignedRole }
        });
        if (syncError) return errorJson('Unable to synchronize the authentication account.', 500, request);
    }

    const publicClient = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: sessionData, error: signInError } = await publicClient.auth.signInWithPassword({ email: account.email, password });
    if (signInError || !sessionData?.session) return errorJson('Unable to create a secure login session.', 500, request);

    const now = new Date().toISOString();
    await client.from('admins').update({
        is_online: true,
        is_logged_in: true,
        call_status: 'available',
        last_login: now,
        last_seen: now
    }).eq('id', account.id);

    try {
        await client.from('activity_logs').insert({
            actor_id: account.id,
            actor_name: account.fullname || account.username,
            actor_role: assignedRole,
            action: 'login',
            category: 'authentication',
            description: 'User signed in to SAFEZONE.',
            target_type: 'admin',
            target_id: account.id,
            metadata: { username: account.username }
        });
    } catch (error) {
        console.error('[dispatcher-auth] login activity log failed:', error);
    }

    return json({
        session: sessionData.session,
        admin: {
            id: account.id,
            username: account.username,
            fullname: account.fullname,
            email: account.email,
            role: assignedRole,
            is_active: true
        }
    }, 200, request);
}

Deno.serve(async (request) => {
    try {
        if (request.method === 'OPTIONS') return optionsResponse(request);
        if (request.method !== 'POST') return errorJson('Method not allowed.', 405, request);
        return await login(request);
    } catch (error) {
        console.error('[dispatcher-auth] unhandled error:', error);
        return errorJson('Unable to process login.', 500, request);
    }
});
