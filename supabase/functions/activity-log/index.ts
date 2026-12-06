import { errorJson, json, optionsResponse } from '../_shared/cors.ts';
import { requireActor, requireAdmin } from '../_shared/supabase.ts';

function numberParam(value: string | null, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.floor(parsed))) : fallback;
}

function validDate(value: string | null) {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function redact(value: unknown, depth = 0): unknown {
    if (depth > 4) return '[truncated]';
    if (Array.isArray(value)) return value.slice(0, 50).map(item => redact(item, depth + 1));
    if (!value || typeof value !== 'object') return value;

    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
        if (/(password|secret|token|session|authorization|service.?role)/i.test(key)) {
            output[key] = '[redacted]';
        } else {
            output[key] = redact(item, depth + 1);
        }
    }
    return output;
}

async function createActivityLog(request: Request) {
    const access = await requireActor(request);
    if (access.response) return access.response;

    let payload: Record<string, unknown>;
    try {
        payload = await request.json();
    } catch (_) {
        return errorJson('A JSON activity payload is required.', 400, request);
    }

    const action = String(payload.action || '').trim().slice(0, 100);
    const category = String(payload.category || '').trim().toLowerCase().slice(0, 50);
    if (!action || !category) return errorJson('Activity action and category are required.', 400, request);

    const rawTargetId = payload.target_id === null || payload.target_id === undefined
        ? ''
        : String(payload.target_id).slice(0, 150);
    const targetId = /^\d+$/.test(rawTargetId) ? rawTargetId : null;
    const metadata = payload.metadata && typeof payload.metadata === 'object'
        ? { ...(payload.metadata as Record<string, unknown>) }
        : {};
    if (rawTargetId && !targetId && metadata.target_id === undefined) metadata.target_id = rawTargetId;

    const record = {
        actor_id: access.actor.id,
        actor_name: access.actor.fullname || access.actor.username || access.authUser.email || 'Unknown user',
        actor_role: String(access.actor.role || '').toLowerCase(),
        action,
        category,
        description: String(payload.description || '').trim().slice(0, 1000) || null,
        target_type: String(payload.target_type || '').trim().slice(0, 100) || null,
        target_id: targetId,
        old_values: payload.old_values === undefined ? null : redact(payload.old_values),
        new_values: payload.new_values === undefined ? null : redact(payload.new_values),
        metadata: Object.keys(metadata).length ? redact(metadata) : null
    };

    const { data, error } = await access.client
        .from('activity_logs')
        .insert(record)
        .select('id, actor_id, actor_name, actor_role, action, category, description, target_type, target_id, old_values, new_values, metadata, created_at')
        .maybeSingle();
    if (error) {
        console.error('[activity-log] insert failed:', error);
        return errorJson('Unable to record activity.', 500, request);
    }
    return json({ activity: data }, 201, request);
}

Deno.serve(async (request) => {
    try {
        if (request.method === 'OPTIONS') return optionsResponse(request);
        if (request.method === 'POST') return await createActivityLog(request);
        if (request.method !== 'GET') return errorJson('Method not allowed.', 405, request);

        const access = await requireAdmin(request);
        if (access.response) return access.response;
        const serviceClient = access.client;

        const url = new URL(request.url);
        const pageSize = numberParam(url.searchParams.get('pageSize'), 15, 1, 100);
        const page = numberParam(url.searchParams.get('page'), 1, 1, 1000000);
        const from = validDate(url.searchParams.get('from'));
        const to = validDate(url.searchParams.get('to'));
        const actorRole = (url.searchParams.get('actorRole') || '').trim().toLowerCase();
        const category = (url.searchParams.get('category') || '').trim();
        const search = (url.searchParams.get('search') || '').trim().slice(0, 120);

        let query = serviceClient
            .from('activity_logs')
            .select('id, actor_id, actor_name, actor_role, action, category, description, target_type, target_id, old_values, new_values, metadata, created_at', { count: 'exact' })
            .order('created_at', { ascending: false })
            .order('id', { ascending: false });

        if (actorRole && ['admin', 'dispatcher', 'responder'].includes(actorRole)) query = query.eq('actor_role', actorRole);
        if (category) {
            const categoryAliases: Record<string, string[]> = {
                authentication: ['authentication', 'auth'],
                reports: ['report', 'reports'],
                responders: ['responder', 'responders'],
                accounts: ['account', 'accounts'],
                stations: ['station', 'stations'],
                system: ['system']
            };
            const aliases = categoryAliases[category.toLowerCase()] || [category];
            query = query.or(aliases.map(value => `category.ilike.${value}`).join(','));
        }
        if (from) query = query.gte('created_at', from);
        if (to) query = query.lte('created_at', to);
        if (search) {
            const escaped = search.replace(/[(),]/g, ' ');
            const filters = [
                `actor_name.ilike.%${escaped}%`,
                `action.ilike.%${escaped}%`,
                `description.ilike.%${escaped}%`
            ];
            // target_id is commonly a UUID. Use an exact UUID comparison so the
            // query remains valid whether the column is uuid or text.
            if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(search)) {
                filters.push(`target_id.eq.${search}`);
            }
            query = query.or(filters.join(','));
        }

        const fromIndex = (page - 1) * pageSize;
        const { data, error, count } = await query.range(fromIndex, fromIndex + pageSize - 1);
        if (error) {
            console.error('[activity-log] query failed:', error);
            return errorJson('Unable to load activity log.', 500, request);
        }

        const total = Number(count) || 0;
        return json({
            activities: Array.isArray(data) ? data : [],
            page,
            pageSize,
            total,
            totalPages: Math.max(1, Math.ceil(total / pageSize))
        }, 200, request);
    } catch (error) {
        console.error('[activity-log] unhandled request error:', error);
        return errorJson('Unable to process activity log request.', 500, request);
    }
});
