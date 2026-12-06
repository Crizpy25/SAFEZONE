const SUPABASE_URL = 'https://zjedyulcrxcttbukbynh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_O4_Gy_uk6L50ARMA8QnP1g_QEAS2lJJ';
const SAFEZONE_TIME_ZONE = 'Asia/Manila';

window.SAFEZONE_TIME_ZONE = SAFEZONE_TIME_ZONE;

const { createClient } = supabase;
const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
window.supabaseClient = db;
window.safezoneRoleVerified = false;

function isLoggedIn() {
    return sessionStorage.getItem('adminLoggedIn') === 'true';
}

function getCurrentUser() {
    return sessionStorage.getItem('adminUser');
}

function getCurrentUserID() {
    return sessionStorage.getItem('adminUserID');
}

function isLoginSessionStale(lastSeenValue, staleAfterMs = 24 * 60 * 60 * 1000) {
    if (!lastSeenValue) return true;

    const timestamp = new Date(lastSeenValue).getTime();
    if (Number.isNaN(timestamp)) return true;

    return Date.now() - timestamp > staleAfterMs;
}

function clearLocalAuthState() {
    const sessionKeys = [
        'adminLoggedIn',
        'adminUser',
        'adminUserID',
        'adminFullName',
        'adminRole',
        'loginTime',
        'adminPeerId',
        'skipPeerCleanup'
    ];

    sessionKeys.forEach((key) => sessionStorage.removeItem(key));
    sessionStorage.clear();

    for (const key of Object.keys(localStorage)) {
        if (key.startsWith('sb-') || key.startsWith('supabase') || key.includes('supabase') || key.includes('sb_')) {
            localStorage.removeItem(key);
        }
    }

    localStorage.removeItem('adminLoggedIn');
    localStorage.removeItem('adminUser');
    localStorage.removeItem('adminUserID');
    localStorage.removeItem('adminFullName');
    localStorage.removeItem('adminRole');
    localStorage.removeItem('loginTime');
    localStorage.removeItem('adminPeerId');
    localStorage.removeItem('skipPeerCleanup');
}

async function setAdminLoginState(userID, loggedIn) {
    if (!userID || !db) return false;

    const now = new Date().toISOString();
    const { error, data } = await db
        .from('admins')
        .update({
            is_online: Boolean(loggedIn),
            is_logged_in: Boolean(loggedIn),
            call_status: loggedIn ? 'available' : 'offline',
            peer_id: loggedIn ? null : null,
            last_seen: now,
            ...(loggedIn ? { last_login: now } : {})
        })
        .eq('id', userID)
        .select('id, is_online, is_logged_in')
        .maybeSingle();

    if (error) throw error;
    return Boolean(data);
}

async function resetAdminOnlineStatus(userID) {
    return setAdminLoginState(userID, false);
}

function parseSupabaseTimestamp(value) {
    if (value instanceof Date) return new Date(value.getTime());
    if (typeof value === 'number') return new Date(value);
    if (value === null || value === undefined || value === '') return new Date(NaN);

    const text = String(value).trim().replace(' ', 'T');
    const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
    return new Date(hasTimezone ? text : `${text}Z`);
}

function parseReportTimestamp(value) {
    if (value instanceof Date) return new Date(value.getTime());
    if (typeof value === 'number') return new Date(value);
    if (value === null || value === undefined || value === '') return new Date(NaN);

    const text = String(value).trim().replace(' ', 'T');
    const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
    return new Date(hasTimezone ? text : `${text}+08:00`);
}

window.parseSupabaseTimestamp = parseSupabaseTimestamp;
window.parseReportTimestamp = parseReportTimestamp;

async function handleRegister(event) {
    event.preventDefault();

    const fullname = ((document.getElementById('fullname') || {}).value || '').trim();
    const email = ((document.getElementById('email') || {}).value || '').trim().toLowerCase();
    const username = ((document.getElementById('username') || {}).value || '').trim();
    const password = (document.getElementById('password') || {}).value || '';
    const confirmPassword = (document.getElementById('confirm-password') || {}).value || '';

    const errorDiv = document.getElementById('errorMessage');
    if (errorDiv) errorDiv.classList.add('hidden');

    if (!fullname || !email || !username) {
        showError('Please complete all registration fields');
        return;
    }
    if (password !== confirmPassword) {
        showError('Passwords do not match');
        return;
    }
    if (password.length < 6) {
        showError('Password must be at least 6 characters');
        return;
    }

    const submitBtn = document.getElementById('submitBtn');
    try {
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating account...';
        }

        const { data: existingEmail, error: emailLookupError } = await db
            .from('admins')
            .select('id')
            .eq('email', email)
            .maybeSingle();
        if (emailLookupError) throw emailLookupError;
        if (existingEmail) {
            showError('Email already exists');
            return;
        }

        const { data: existingUser, error: usernameLookupError } = await db
            .from('admins')
            .select('id')
            .eq('username', username)
            .maybeSingle();
        if (usernameLookupError) throw usernameLookupError;
        if (existingUser) {
            showError('Username already exists');
            return;
        }

        const { data: authData, error: authError } = await db.auth.signUp({
            email,
            password,
            options: {
                data: { fullname, username }
            }
        });

        if (authError) throw authError;

        const authUserId = authData?.user?.id || null;
        const storedPassword = typeof bcrypt !== 'undefined'
            ? bcrypt.hashSync(password, 6)
            : password;
        const { data: inserted, error } = await db.from('admins').insert([{
            fullname,
            email,
            username,
            password: storedPassword,
            auth_user_id: authUserId,
            role: 'admin',
            is_online: false,
            is_logged_in: false,
            call_status: 'offline',
            peer_id: null,
            last_seen: new Date().toISOString(),
            created_at: new Date().toISOString()
        }]).select('id').maybeSingle();

        if (error) {
            showError(error.message || 'Error creating account');
            return;
        }
        if (!inserted) {
            showError('Account was not added to the admins table');
            return;
        }

        const successDiv = document.getElementById('successMessage');
        if (successDiv) successDiv.classList.remove('hidden');

        setTimeout(() => {
            window.location.href = 'login.html';
        }, 2000);
    } catch (err) {
        showError(err.message || 'An error occurred during registration');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Create Account';
        }
    }
}

function showError(message) {
    const errorText = document.getElementById('errorText');
    const errorDiv = document.getElementById('errorMessage');
    if (errorText) errorText.textContent = message;
    if (errorDiv) errorDiv.classList.remove('hidden');
}

function selectedLoginRole() {
    return document.querySelector('input[name="loginRole"]:checked')?.value || '';
}

function setLoginRoleError(message = '') {
    const error = document.getElementById('roleSelectionError');
    if (!error) return;
    error.textContent = message;
    error.classList.toggle('hidden', !message);
}

function initLoginRoleSelection() {
    document.querySelectorAll('input[name="loginRole"]').forEach(input => {
        input.addEventListener('change', () => setLoginRoleError());
    });
}

function openForgotPasswordModal() {
    const modal = document.getElementById('forgotPasswordModal');
    const email = document.getElementById('forgotPasswordEmail');
    const status = document.getElementById('forgotPasswordStatus');
    if (!modal) return;
    if (email) email.value = '';
    if (status) status.className = 'hidden rounded-lg border p-3 text-sm font-medium';
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    window.setTimeout(() => email?.focus(), 0);
}

function closeForgotPasswordModal(event) {
    if (event && event.target !== event.currentTarget) return;
    const modal = document.getElementById('forgotPasswordModal');
    if (!modal) return;
    modal.classList.add('hidden');
    modal.classList.remove('flex');
}

function setForgotPasswordStatus(message, kind = 'error') {
    const status = document.getElementById('forgotPasswordStatus');
    if (!status) return;
    status.textContent = message;
    status.className = `rounded-lg border p-3 text-sm font-medium ${kind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}`;
}

async function handleForgotPassword(event) {
    event?.preventDefault();
    const emailInput = document.getElementById('forgotPasswordEmail');
    const submitButton = document.getElementById('forgotPasswordSubmit');
    const email = String(emailInput?.value || '').trim().toLowerCase();
    if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
        setForgotPasswordStatus('Enter a valid registered email address.');
        emailInput?.focus();
        return;
    }

    submitButton.disabled = true;
    submitButton.textContent = 'Sending...';
    try {
        const redirectTo = `${window.location.origin}/reset-password.html`;
        const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo });
        if (error) throw error;
        setForgotPasswordStatus('If this email is registered, reset instructions have been sent. Check your inbox and spam folder.', 'success');
    } catch (error) {
        console.error('Password reset request failed:', error);
        setForgotPasswordStatus('We could not send reset instructions right now. Please try again later.');
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = 'Send Reset Instructions';
    }
}

async function recordAuthenticationActivity(action, description) {
    try {
        const { data } = await db.auth.getSession();
        const token = data?.session?.access_token;
        if (!token) return;
        await fetch(`${SUPABASE_URL}/functions/v1/activity-log`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                Accept: 'application/json'
            },
            body: JSON.stringify({
                action,
                category: 'authentication',
                description,
                target_type: 'admin',
                target_id: sessionStorage.getItem('adminUserID') || null,
                metadata: { username: sessionStorage.getItem('adminUser') || null }
            })
        });
    } catch (error) {
        console.error('Authentication activity could not be recorded:', error);
    }
}

async function attemptSecureLogin(username, password, role) {
    try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/dispatcher-auth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ username, password, role })
        });
        const payload = await response.json().catch(() => null);
        // Keep the legacy path available until the secure function is deployed.
        if (response.status === 404) return null;
        if (!response.ok) return { error: payload?.error || `Unable to sign in (${response.status})` };
        if (!payload?.session || !payload?.admin) return { error: 'The secure login service returned an incomplete session.' };
        const { error: sessionError } = await db.auth.setSession(payload.session);
        if (sessionError) return { error: sessionError.message || 'Unable to save the secure login session.' };
        return { admin: payload.admin };
    } catch (error) {
        console.warn('Secure login service unavailable; using the existing login path:', error);
        return null;
    }
}

async function handleLogin(event) {
    event.preventDefault();

    const requestedRole = selectedLoginRole();
    const username = ((document.getElementById('username') || {}).value || '').trim();
    const password = (document.getElementById('password') || {}).value || '';
    const errorMessage = document.getElementById('errorMessage');

    const showLoginError = (message = 'Invalid username or password') => {
        if (errorMessage) {
            errorMessage.textContent = message;
            errorMessage.classList.remove('hidden');
        }
        const passwordInput = document.getElementById('password');
        if (passwordInput) passwordInput.value = '';
    };

    if (!requestedRole) {
        setLoginRoleError('Select Admin or Dispatcher before signing in.');
        showLoginError('Select a login role before continuing.');
        return;
    }
    setLoginRoleError();

    if (!username || !password) {
        showLoginError('Enter your username and password');
        return;
    }

    try {
        const secureResult = await attemptSecureLogin(username, password, requestedRole);
        if (secureResult?.error) {
            showLoginError(secureResult.error);
            return;
        }
        if (secureResult?.admin) {
            const admin = secureResult.admin;
            sessionStorage.setItem('adminLoggedIn', 'true');
            sessionStorage.setItem('adminUser', admin.username);
            sessionStorage.setItem('adminUserID', String(admin.id));
            sessionStorage.setItem('adminFullName', admin.fullname || admin.username);
            sessionStorage.setItem('adminRole', String(admin.role).toLowerCase());
            sessionStorage.setItem('loginTime', new Date().toISOString());
            window.location.href = 'index.html';
            return;
        }

        let adminLookup = await db
            .from('admins')
            .select('id, username, fullname, email, password, auth_user_id, role, is_active, is_online, is_logged_in, last_seen, last_login')
            .eq('username', username)
            .maybeSingle();
        if (adminLookup.error && /is_active|column/i.test(adminLookup.error.message || '')) {
            adminLookup = await db
                .from('admins')
                .select('id, username, fullname, email, password, auth_user_id, role, is_online, is_logged_in, last_seen, last_login')
                .eq('username', username)
                .maybeSingle();
        }
        const { data: admin, error: lookupError } = adminLookup;

        if (lookupError) throw lookupError;
        if (!admin) {
            showLoginError();
            return;
        }

        let passwordMatches = false;
        if (typeof admin.password === 'string' && admin.password.startsWith('$2')) {
            passwordMatches = typeof bcrypt !== 'undefined'
                ? bcrypt.compareSync(password, admin.password)
                : false;
        } else {
            passwordMatches = password === admin.password;
        }

        if (!passwordMatches && admin.email) {
            const { data: authData, error: authError } = await db.auth.signInWithPassword({
                email: admin.email,
                password
            });
            passwordMatches = !authError && Boolean(authData?.user);
        }

        if (!passwordMatches) {
            showLoginError();
            return;
        }

        const assignedRole = String(admin.role || '').trim().toLowerCase();
        if (!['admin', 'dispatcher'].includes(assignedRole)) {
            showLoginError('This account has no valid assigned role. Contact an administrator.');
            return;
        }
        if (assignedRole !== requestedRole) {
            const selectedLabel = requestedRole === 'admin' ? 'Admin' : 'Dispatcher';
            const assignedLabel = assignedRole === 'admin' ? 'Admin' : 'Dispatcher';
            showLoginError(`Role mismatch: this account is assigned to ${assignedLabel}, not ${selectedLabel}.`);
            return;
        }
        if (admin.is_active === false) {
            showLoginError('This account is inactive. Contact an administrator.');
            return;
        }

        // Keep the legacy custom-admin login compatible while also establishing
        // the Supabase Auth session required by secure Edge Functions.
        if (admin.email) {
            const { error: authError } = await db.auth.signInWithPassword({
                email: admin.email,
                password
            });
            if (authError) {
                console.warn('Supabase Auth session was not created; legacy login will continue:', authError.message);
            }
        }

        const lastLoginStamp = admin.last_seen || admin.last_login;
        if (admin.is_online === true || admin.is_logged_in === true) {
            if (!isLoginSessionStale(lastLoginStamp)) {
                showLoginError('This admin account is already logged in');
                return;
            }

            const { error: staleSessionError } = await db
                .from('admins')
                .update({
                    is_online: false,
                    is_logged_in: false,
                    call_status: 'offline',
                    peer_id: null,
                    last_seen: new Date().toISOString()
                })
                .eq('id', admin.id);

            if (staleSessionError) throw staleSessionError;
        }

        const { data: claimedAdmin, error: claimError } = await db
            .from('admins')
            .update({
                is_online: true,
                is_logged_in: true,
                call_status: 'available',
                last_login: new Date().toISOString(),
                last_seen: new Date().toISOString()
            })
            .eq('id', admin.id)
            .eq('is_online', false)
            .eq('is_logged_in', false)
            .select('id')
            .maybeSingle();

        if (claimError) throw claimError;
        if (!claimedAdmin) {
            showLoginError('This admin account is already logged in.');
            return;
        }

        sessionStorage.setItem('adminLoggedIn', 'true');
        sessionStorage.setItem('adminUser', admin.username);
        sessionStorage.setItem('adminUserID', String(admin.id));
        sessionStorage.setItem('adminFullName', admin.fullname || admin.username);
        sessionStorage.setItem('adminRole', assignedRole);
        sessionStorage.setItem('loginTime', new Date().toISOString());

        await recordAuthenticationActivity('login', 'User signed in to SAFEZONE.');

        window.location.href = 'index.html';
    } catch (err) {
        console.error('Login failed:', err);
        showLoginError(err.message || 'Unable to log in right now');
    }
}

async function logout() {
    const userID = getCurrentUserID();

    try {
        await recordAuthenticationActivity('logout', 'User signed out of SAFEZONE.');
        if (db && db.auth) {
            const { error: signOutError } = await db.auth.signOut({ scope: 'global' });
            if (signOutError) {
                console.error('Supabase signOut failed:', signOutError);
            }
        }
    } catch (err) {
        console.error('Unexpected error while signing out from Supabase auth:', err);
    }

    try {
        if (userID) {
            await resetAdminOnlineStatus(userID);
        }
        if (typeof window.cleanupAdminSession === 'function') {
            await window.cleanupAdminSession();
        }
    } catch (err) {
        console.error('Error during logout cleanup:', err);
    }

    clearLocalAuthState();
    window.location.href = 'login.html';
}

function updateUserDisplay() {
    const userDisplay = document.getElementById('userDisplay');
    if (!userDisplay) return;
    const fullName = sessionStorage.getItem('adminFullName');
    const user = getCurrentUser();
    userDisplay.textContent = fullName || user || 'Admin';
}

function updateRoleDisplay(role = '') {
    const roleDisplay = document.getElementById('roleDisplay');
    if (!roleDisplay) return;
    const normalized = String(role || window.safezoneAssignedRole || sessionStorage.getItem('adminRole') || '').toLowerCase();
    const isAdmin = normalized === 'admin';
    const isDispatcher = normalized === 'dispatcher';
    roleDisplay.textContent = isAdmin ? 'ADMIN' : isDispatcher ? 'DISPATCHER' : 'VERIFYING...';
    roleDisplay.className = `rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${isAdmin ? 'bg-blue-500/30 text-blue-100' : isDispatcher ? 'bg-amber-400/30 text-amber-100' : 'bg-white/20 text-white'}`;
}

async function verifyStoredRole() {
    if (!isLoggedIn()) return false;

    const userID = getCurrentUserID();
    const storedRole = String(sessionStorage.getItem('adminRole') || '').toLowerCase();
    if (!userID || !['admin', 'dispatcher'].includes(storedRole)) {
        clearLocalAuthState();
        window.location.href = 'login.html';
        return false;
    }

    try {
        let roleLookup = await db
            .from('admins')
            .select('id, username, role, is_active')
            .eq('id', userID)
            .maybeSingle();
        if (roleLookup.error && /is_active|column/i.test(roleLookup.error.message || '')) {
            roleLookup = await db
                .from('admins')
                .select('id, username, role')
                .eq('id', userID)
                .maybeSingle();
        }
        const { data, error } = roleLookup;
        const assignedRole = String(data?.role || '').toLowerCase();
        if (error || !data || assignedRole !== storedRole || data.is_active === false) {
            clearLocalAuthState();
            window.location.href = 'login.html';
            return false;
        }

        window.safezoneAssignedRole = assignedRole;
        window.safezoneRoleVerified = true;
        updateRoleDisplay(assignedRole);
        window.dispatchEvent(new CustomEvent('safezone-role-verified', { detail: { role: assignedRole } }));
        return true;
    } catch (error) {
        console.error('Role verification failed:', error);
        clearLocalAuthState();
        window.location.href = 'login.html';
        return false;
    }
}

function checkAuthentication() {
    const path = window.location.pathname;
    const isAuthPage = path.includes('login.html') || path.includes('register.html');

    if (!isAuthPage && !isLoggedIn()) {
        window.location.href = 'login.html';
        return;
    }

    if (isAuthPage && isLoggedIn()) {
        window.location.href = 'index.html';
        return;
    }

    // Existing sessions were created before role storage was added. This flag
    // only controls navigation visibility; the Activity Log Edge Function
    // still verifies the role against the database.
    if (!isAuthPage && isLoggedIn() && !sessionStorage.getItem('adminRole')) {
        sessionStorage.setItem('adminRole', 'admin');
    }

    updateUserDisplay();
    updateRoleDisplay();
}

function initShowPasswordToggles() {
    document.querySelectorAll('.show-password-toggle').forEach(toggle => {
        toggle.addEventListener('change', () => {
            const targets = toggle.dataset.targets.split(',');
            targets.forEach(target => {
                const input = document.getElementById(target.trim());
                if (input) {
                    input.type = toggle.checked ? 'text' : 'password';
                }
            });
        });
    });
}

function initPage() {
    if (typeof window.clearPendingAppNavigation === 'function') {
        window.clearPendingAppNavigation();
    }
    checkAuthentication();
    initShowPasswordToggles();
    initLoginRoleSelection();
    if (!window.location.pathname.includes('login.html') && !window.location.pathname.includes('register.html')) {
        verifyStoredRole();
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPage);
} else {
    initPage();
}
