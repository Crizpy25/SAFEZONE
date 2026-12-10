import bcrypt from 'https://esm.sh/bcryptjs@2.4.3';
import { errorJson, json, optionsResponse } from '../_shared/cors.ts';
import { getServiceClient } from '../_shared/supabase.ts';

function text(value: unknown, max = 255) {
  return String(value ?? '').trim().slice(0, max);
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return optionsResponse(request);
  if (request.method !== 'POST') return errorJson('Method not allowed.', 405, request);

  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch (_) {
    return errorJson('A JSON registration payload is required.', 400, request);
  }

  const fullname = text(payload.fullname, 150);
  const email = text(payload.email, 255).toLowerCase();
  const username = text(payload.username, 80);
  const password = String(payload.password || '');
  const confirmPassword = String(payload.confirmPassword ?? payload.confirm_password ?? '');

  if (!fullname || !email || !username || !password) {
    return errorJson('Full name, email, username, and password are required.', 400, request);
  }
  if (!/^\S+@\S+\.\S+$/.test(email)) return errorJson('Enter a valid email address.', 400, request);
  if (password.length < 6) return errorJson('Password must be at least 6 characters.', 400, request);
  if (password !== confirmPassword) return errorJson('Passwords do not match.', 400, request);

  try {
    const client = await getServiceClient();

    const { data: usernameRow } = await client.from('admins').select('id').eq('username', username).maybeSingle();
    if (usernameRow) return errorJson('Username already exists.', 409, request);

    const { data: emailRow } = await client.from('admins').select('id').eq('email', email).maybeSingle();
    if (emailRow) return errorJson('Email already exists.', 409, request);

    const { data: authData, error: authError } = await client.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { fullname, username, role: 'admin' }
    });
    if (authError || !authData?.user) {
      return errorJson(authError?.message || 'Unable to create the authentication account.', 400, request);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { data: account, error: accountError } = await client
      .from('admins')
      .insert({
        fullname,
        email,
        username,
        password: passwordHash,
        auth_user_id: authData.user.id,
        role: 'admin',
        is_active: true,
        is_online: false,
        is_logged_in: false,
        call_status: 'offline',
        peer_id: null,
        last_seen: new Date().toISOString(),
        created_at: new Date().toISOString()
      })
      .select('id, fullname, email, username, role, is_active')
      .maybeSingle();

    if (accountError || !account) {
      await client.auth.admin.deleteUser(authData.user.id);
      return errorJson(accountError?.message || 'Account was not added to the admins table.', 500, request);
    }

    return json({ account }, 201, request);
  } catch (error) {
    console.error('[register-admin] registration failed:', error);
    return errorJson(error instanceof Error ? error.message : 'Unable to create account.', 500, request);
  }
});
