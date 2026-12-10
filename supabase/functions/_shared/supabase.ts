import { errorJson } from './cors.ts';

let serviceClient: any = null;

export async function getServiceClient() {
    if (serviceClient) return serviceClient;

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) {
        throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
    }

    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
    serviceClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false }
    });
    return serviceClient;
}

function bearerToken(request: Request) {
    const value = request.headers.get('Authorization') || '';
    return value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export async function requireActor(request: Request) {
    const token = bearerToken(request);
    if (!token) return { response: errorJson('Authentication required.', 401, request) };

    let client;
    try {
        client = await getServiceClient();
    } catch (error) {
        console.error('[activity-log] service client unavailable:', error);
        return { response: errorJson('Activity log service is not configured.', 500, request) };
    }

    const { data: authData, error: authError } = await client.auth.getUser(token);
    if (authError || !authData?.user) return { response: errorJson('Invalid authentication session.', 401, request) };

    const authUser = authData.user;
    const { data: linkedAdmin, error: linkedAdminError } = await client
        .from('admins')
        .select('id, username, fullname, email, role, auth_user_id')
        .eq('auth_user_id', authUser.id)
        .maybeSingle();

    if (linkedAdminError) return { response: errorJson('Unable to verify administrator access.', 500, request) };
    let admin = linkedAdmin;
    if (!admin && authUser.email) {
        const { data: emailAdmin, error: emailAdminError } = await client
            .from('admins')
            .select('id, username, fullname, email, role, auth_user_id')
            .eq('email', authUser.email)
            .maybeSingle();
        if (emailAdminError) return { response: errorJson('Unable to verify administrator access.', 500, request) };
        admin = emailAdmin;
    }
    const role = String(admin?.role || '').toLowerCase();
    if (!admin || !['admin', 'dispatcher', 'responder'].includes(role)) {
        return { response: errorJson('Authorized staff access required.', 403, request) };
    }

    return { actor: admin, authUser, client };
}

export async function requireAdmin(request: Request) {
    const access = await requireActor(request);
    if (access.response) return access;
    if (String(access.actor?.role || '').toLowerCase() !== 'admin') {
        return { response: errorJson('Administrator access required.', 403, request) };
    }
    return access;
}
