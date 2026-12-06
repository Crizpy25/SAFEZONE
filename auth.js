const SUPABASE_URL = 'https://zjedyulcrxcttbukbynh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_O4_Gy_uk6L50ARMA8QnP1g_QEAS2lJJ';
const SAFEZONE_TIME_ZONE = 'Asia/Manila';

window.SAFEZONE_TIME_ZONE = SAFEZONE_TIME_ZONE;

const { createClient } = supabase;
const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
window.supabaseClient = db;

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

async function handleLogin(event) {
    event.preventDefault();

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

    if (!username || !password) {
        showLoginError('Enter your username and password');
        return;
    }

    try {
        const { data: admin, error: lookupError } = await db
            .from('admins')
            .select('id, username, fullname, email, password, auth_user_id, is_online, is_logged_in, last_seen, last_login')
            .eq('username', username)
            .maybeSingle();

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
        sessionStorage.setItem('loginTime', new Date().toISOString());

        window.location.href = 'index.html';
    } catch (err) {
        console.error('Login failed:', err);
        showLoginError(err.message || 'Unable to log in right now');
    }
}

async function logout() {
    const userID = getCurrentUserID();

    try {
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

    updateUserDisplay();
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
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPage);
} else {
    initPage();
}
