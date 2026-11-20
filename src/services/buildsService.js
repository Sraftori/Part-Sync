import { isPriceStale, isValidComponentPrice } from '@/lib/offerRanking';
import { calculateBuildTotals } from '@/lib/buildTotals';
import { isSupabaseConfigured, requireSupabase, supabase } from './supabaseClient';
import { loadCatalogue } from '@/hooks/useComponents';
import { slugify } from '@/lib/utils';
import i18n from '@/i18n';
function mapBuildRow(row, priceHealth = null) {
    const storedPrice = Number(row.total_price);
    const priceComplete = priceHealth?.priceComplete ?? Number.isFinite(storedPrice);
    return {
        id: row.id,
        userId: row.user_id,
        name: row.name,
        slug: row.slug,
        description: row.description,
        useCase: row.use_case,
        totalPrice: priceComplete ? (priceHealth?.totalPrice ?? storedPrice) : null,
        priceComplete,
        priceIsStale: priceHealth?.priceIsStale ?? false,
        totalPowerWatts: priceHealth && Object.hasOwn(priceHealth, 'totalPowerWatts')
            ? priceHealth.totalPowerWatts
            : row.total_power_watts,
        buildScore: priceHealth?.priceComplete === false ? null : row.build_score,
        scoreBreakdown: priceHealth?.priceComplete === false ? null : row.score_breakdown ?? null,
        componentIds: priceHealth?.componentIds ?? [],
        isPublic: row.is_public,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}
/**
 * Re-check the saved line-item quotes before showing a persisted build total.
 * Old builds may predate the placeholder-price guard, so their cached total is
 * not trusted unless every saved line item still has a valid EGP price.
 */
async function mapBuildRowsWithPriceHealth(buildRows) {
    if (!buildRows?.length)
        return [];
    const buildIds = buildRows.map((build) => build.id);
    const { data: itemRows, error } = await supabase
        .from('build_items')
        .select('build_id, quantity, price_at_add, component_key, component_snapshot, components(*)')
        .in('build_id', buildIds);
    if (error) {
        console.warn('[Builds] Could not verify saved item prices:', error.message);
        return buildRows.map((row) => mapBuildRow(row, {
            priceComplete: false,
            totalPrice: null,
            priceIsStale: true,
            totalPowerWatts: null,
            componentIds: [],
        }));
    }
    const grouped = new Map();
    for (const item of itemRows ?? []) {
        const list = grouped.get(item.build_id) ?? [];
        list.push(item);
        grouped.set(item.build_id, list);
    }
    return buildRows.map((row) => {
        const lineItems = grouped.get(row.id) ?? [];
        if (lineItems.length === 0) {
            return mapBuildRow(row, {
                priceComplete: false,
                totalPrice: null,
                priceIsStale: true,
                totalPowerWatts: null,
                componentIds: [],
            });
        }
        const parts = lineItems.map((item) => {
            const snapshot = item.component_snapshot && typeof item.component_snapshot === 'object'
                ? item.component_snapshot
                : {};
            const rawPrice = item.price_at_add ?? snapshot.price ?? item.components?.price;
            const rawQuantity = Number(item.quantity ?? 1);
            const quantity = Number.isFinite(rawQuantity) ? Math.max(1, Math.min(16, Math.floor(rawQuantity))) : 1;
            const checkedAt = snapshot.priceUpdatedAt ?? snapshot.price_updated_at ?? snapshot.updatedAt ?? '';
            const explicitlyStale = snapshot.priceIsStale ?? snapshot.price_is_stale;
            return {
                category: snapshot.category ?? item.components?.category,
                price: Number(rawPrice),
                currency: snapshot.currency ?? item.components?.currency ?? 'EGP',
                quantity,
                powerDrawWatts: snapshot.powerDrawWatts ?? snapshot.power_draw_watts ?? item.components?.power_draw_watts ?? null,
                priceIsStale: explicitlyStale === true || (explicitlyStale !== false && isPriceStale(checkedAt)),
                componentId: snapshot.id ?? item.component_key ?? item.components?.id ?? null,
            };
        });
        const totals = calculateBuildTotals(parts);
        const priceComplete = totals.priceComplete && totals.itemCount === lineItems.length;
        return mapBuildRow(row, {
            priceComplete,
            totalPrice: priceComplete ? totals.totalPrice : null,
            totalPowerWatts: totals.totalWatts,
            priceIsStale: parts.some((part) => part.priceIsStale),
            componentIds: parts.map((part) => part.componentId).filter(Boolean),
        });
    });
}

function isUuid(value) {
    return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function mapComponentSnapshot(snapshot, row) {
    if (!snapshot || typeof snapshot !== 'object')
        return null;
    const component = snapshot;
    const price = Number(row.price_at_add ?? component.price);
    return {
        id: component.id ?? row.component_key ?? row.component_id,
        category: component.category,
        brand: component.brand ?? '',
        model: component.model ?? component.name ?? '',
        name: component.name ?? component.model ?? 'Saved component',
        nameAr: component.nameAr ?? component.name_ar ?? null,
        specs: component.specs ?? {},
        price: Number.isFinite(price) ? price : Number(component.price) || 0,
        currency: component.currency ?? 'EGP',
        stockStatus: component.stockStatus ?? 'unknown',
        storeLinks: Array.isArray(component.storeLinks) ? component.storeLinks : [],
        performanceScore: component.performanceScore ?? component.performance_score ?? null,
        powerDrawWatts: component.powerDrawWatts ?? component.power_draw_watts ?? null,
        imageUrl: component.imageUrl ?? component.image_url ?? null,
        isActive: component.isActive ?? false,
        createdAt: component.createdAt ?? component.created_at ?? null,
        updatedAt: component.updatedAt ?? component.updated_at ?? null,
        priceUpdatedAt: component.priceUpdatedAt ?? component.price_updated_at ?? null,
        priceIsStale: component.priceIsStale ?? isPriceStale(component.priceUpdatedAt ?? component.price_updated_at ?? ''),
    };
}
async function currentUserId() {
    const client = requireSupabase();
    const { data, error } = await client.auth.getUser();
    if (error || !data.user)
        throw new Error(i18n.t('errors.signInToSave'));
    return data.user.id;
}
/** Make a slug unique by appending a short suffix on collision. */
async function uniqueSlug(base) {
    const client = requireSupabase();
    const root = slugify(base) || 'build';
    for (let attempt = 0; attempt < 6; attempt += 1) {
        const candidate = attempt === 0 ? root : `${root}-${Math.random().toString(36).slice(2, 6)}`;
        const { data } = await client.from('builds').select('id').eq('slug', candidate).maybeSingle();
        if (!data)
            return candidate;
    }
    return `${root}-${Date.now().toString(36)}`;
}
/** Insert a build + its items. Totals are also enforced by a DB trigger. */
export async function saveBuild(input) {
    const client = requireSupabase();
    const userId = await currentUserId();
    const components = Array.isArray(input.components) ? input.components : [];
    if (!components.length)
        throw new Error('لا يمكن حفظ تجميعة فارغة. أضف مكونًا واحدًا على الأقل.');

    const quantities = input.quantities ?? {};
    const lineItems = components.map((component) => {
        const price = Number(component.price);
        const quantityValue = Number(quantities[component.category] ?? component.quantity ?? 1);
        const quantity = Number.isFinite(quantityValue) ? Math.max(1, Math.min(16, Math.floor(quantityValue))) : 1;
        if (!isValidComponentPrice(component))
            throw new Error(`سعر المكون ${component.name ?? component.category} غير صالح أو غير مؤكد، لذلك لم يتم حفظ التجميعة.`);
        return { component, price, quantity };
    });
    const totals = calculateBuildTotals(lineItems.map(({ component, quantity }) => ({ ...component, quantity })));
    if (totals.mixedCurrencies || totals.itemCount !== lineItems.length)
        throw new Error('لا يمكن حفظ تجميعة تحتوي أسعارًا بعملات مختلفة أو أسعارًا غير صالحة.');
    const totalPrice = Math.round(totals.totalPrice);
    const totalPowerWatts = totals.totalWatts;
    const savedPriceHealth = {
        priceComplete: true,
        totalPrice,
        totalPowerWatts,
        priceIsStale: lineItems.some(({ component }) => component.priceIsStale === true || (component.priceIsStale !== false && isPriceStale(component.priceUpdatedAt ?? component.updatedAt ?? ''))),
        componentIds: lineItems.map(({ component }) => component.id),
    };
    const slug = await uniqueSlug(input.name);
    const { data: build, error } = await client
        .from('builds')
        .insert({
            user_id: userId,
            name: input.name,
            slug,
            description: input.description ?? null,
            use_case: input.useCase,
            // The trigger recalculates these from build_items; initial values keep
            // the build correct even on projects that have not yet applied migration 016.
            total_price: totalPrice,
            total_power_watts: totalPowerWatts,
            build_score: input.buildScore,
            score_breakdown: input.scoreBreakdown,
            is_public: input.isPublic ?? false,
        })
        .select()
        .single();
    if (error || !build)
        throw new Error(i18n.t('errors.saveFailed', { detail: error?.message ?? i18n.t('errors.unknown') }));

    const rows = lineItems.map(({ component, price, quantity }) => ({
        build_id: build.id,
        // The old components table uses UUIDs. Retailer SKU IDs remain in
        // component_key and the JSON snapshot so they are never sent to a UUID column.
        component_id: isUuid(component.id) ? component.id : null,
        component_key: String(component.id),
        component_snapshot: {
            id: component.id,
            category: component.category,
            brand: component.brand,
            model: component.model,
            name: component.name,
            nameAr: component.nameAr ?? null,
            specs: component.specs ?? {},
            price,
            currency: component.currency ?? 'EGP',
            stockStatus: component.stockStatus ?? 'unknown',
            storeLinks: Array.isArray(component.storeLinks) ? component.storeLinks : [],
            performanceScore: component.performanceScore ?? null,
            powerDrawWatts: Number(component.powerDrawWatts) || 0,
            imageUrl: component.imageUrl ?? null,
            isActive: component.isActive ?? true,
            createdAt: component.createdAt ?? null,
            updatedAt: component.updatedAt ?? null,
            priceUpdatedAt: component.priceUpdatedAt ?? null,
            priceIsStale: component.priceIsStale ?? true,
        },
        quantity,
        price_at_add: price,
    }));
    const { error: itemsError } = await client.from('build_items').insert(rows);
    if (itemsError) {
        await client.from('builds').delete().eq('id', build.id);
        if (itemsError.code === '42703' || /component_key|component_snapshot/i.test(itemsError.message ?? '')) {
            throw new Error('قاعدة البيانات تحتاج تطبيق migration 016_retailer_build_item_snapshots.sql قبل حفظ التجميعات الجديدة.');
        }
        throw new Error(`Could not save the parts: ${itemsError.message}`);
    }

    const { data: savedBuild, error: reloadError } = await client
        .from('builds')
        .select('*')
        .eq('id', build.id)
        .single();
    if (reloadError)
        return mapBuildRow({ ...build, total_price: totalPrice, total_power_watts: totalPowerWatts }, savedPriceHealth);
    return mapBuildRow(savedBuild ?? { ...build, total_price: totalPrice, total_power_watts: totalPowerWatts }, savedPriceHealth);
}
/**
 * Load a build by slug with its parts (works for anonymous visitors).
 *
 * ── Phase 15: what a saved build's parts are ───────────────────────────────
 * `build_items.component_id` points at the legacy `components` table — the shape
 * users saved before the catalogue moved to real retailer listings. Two things
 * happen here now, in order:
 *
 *   1. try the legacy id (a build saved by an older deploy still resolves);
 *   2. otherwise fall back to a SKU match against the live catalogue by name, so
 *      a build saved today — whose id is `sku:gpu:asus:geforce|5070|12` — opens
 *      with the parts it was built from.
 *
 * The fallback keeps the Build Doctor (and "Open in builder") useful for every
 * build, instead of rendering an empty page for anything saved after the move.
 */
export async function getBuildBySlug(slug) {
    if (!isSupabaseConfigured || !supabase)
        return null;
    const { data: build, error } = await supabase.from('builds').select('*').eq('slug', slug).maybeSingle();
    if (error)
        throw new Error(`Could not load the build: ${error.message}`);
    if (!build)
        return null;
    const { data: items, error: itemsError } = await supabase
        .from('build_items')
        .select('quantity, price_at_add, component_key, component_snapshot, components(*)')
        .eq('build_id', build.id);
    if (itemsError)
        throw new Error(`Could not load the parts: ${itemsError.message}`);

    let catalogue = null;
    const loadCatalogueOnce = async () => {
        catalogue ??= await loadCatalogue();
        return catalogue;
    };
    const mapped = [];
    let missingItems = 0;
    for (const row of items ?? []) {
        const rawPriceAtAdd = row.price_at_add;
        const priceAtAdd = rawPriceAtAdd !== null && rawPriceAtAdd !== undefined
            ? Number(rawPriceAtAdd)
            : Number.NaN;
        const quantityValue = Number(row.quantity ?? 1);
        const quantity = Number.isFinite(quantityValue) ? Math.max(1, Math.min(16, Math.floor(quantityValue))) : 1;
        const savedSnapshot = mapComponentSnapshot(row.component_snapshot, row);
        if (savedSnapshot) {
            mapped.push({
                component: {
                    ...savedSnapshot,
                    price: Number.isFinite(priceAtAdd) ? priceAtAdd : savedSnapshot.price,
                    quantity,
                },
                quantity,
                priceAtAdd: Number.isFinite(priceAtAdd) ? priceAtAdd : savedSnapshot.price,
            });
            continue;
        }
        if (row.components) {
            // Older rows have a relation to the retired component seed table.
            // Keep their exact saved price; never replace it with a new catalogue quote.
            const legacy = row.components;
            const savedPrice = Number.isFinite(priceAtAdd) ? priceAtAdd : Number(legacy.price);
            mapped.push({
                component: {
                    id: legacy.id,
                    category: legacy.category,
                    brand: legacy.brand,
                    model: legacy.model,
                    name: legacy.name,
                    nameAr: legacy.name_ar,
                    specs: legacy.specs ?? {},
                    price: savedPrice,
                    currency: legacy.currency ?? 'EGP',
                    stockStatus: 'unknown',
                    storeLinks: [],
                    performanceScore: legacy.performance_score,
                    powerDrawWatts: legacy.power_draw_watts,
                    imageUrl: legacy.image_url,
                    isActive: false,
                    createdAt: legacy.created_at,
                    updatedAt: legacy.updated_at,
                    priceUpdatedAt: null,
                    priceIsStale: true,
                    quantity,
                },
                quantity,
                priceAtAdd: savedPrice,
            });
            continue;
        }

        // Listing-based builds can resolve to the live catalogue by SKU. The saved
        // price-at-add remains authoritative for this historical build, not today's quote.
        const savedId = String(row.component_key ?? '');
        const live = await loadCatalogueOnce();
        const component = live.find((entry) => entry.id === savedId) ??
            live.find((entry) => entry.name === savedId);
        if (!component) {
            missingItems += 1;
            continue;
        }
        const resolvedPrice = Number.isFinite(priceAtAdd) ? priceAtAdd : Number(component.price);
        mapped.push({
            component: {
                ...component,
                price: resolvedPrice,
                quantity,
                // No saved quote timestamp exists on this legacy row, so do not call it fresh.
                priceIsStale: true,
            },
            quantity,
            priceAtAdd: resolvedPrice,
        });
    }

    const totals = calculateBuildTotals(mapped.map(({ component, quantity }) => ({ ...component, quantity })));
    const priceComplete = missingItems === 0 && mapped.length === (items ?? []).length && totals.priceComplete;
    const priceIsStale = mapped.some(({ component }) => component.priceIsStale === true || isPriceStale(component.priceUpdatedAt ?? ''));
    const priceHealth = {
        priceComplete,
        totalPrice: priceComplete ? totals.totalPrice : null,
        priceIsStale,
        totalPowerWatts: missingItems === 0 ? totals.totalWatts : null,
        componentIds: mapped.map(({ component }) => component.id).filter(Boolean),
    };
    return {
        build: mapBuildRow(build, priceHealth),
        items: mapped,
        missingItems,
    };
}
/**
 * Builds the Community page can read.
 *
 * Removed in an earlier cleanup as "unused", which was wrong once Community was
 * pointed at the database: without it the page had no real source and rendered
 * curated demo builds with no indication they were samples.
 *
 * Returns `null` — not `[]` — when the database is unavailable. The caller needs
 * to distinguish "nobody has published yet" (show an empty state) from "there is
 * no database here" (show labelled demo data).
 */
export async function listCommunityBuilds(limit = 24) {
    if (!isSupabaseConfigured || !supabase)
        return null;
    const { data, error } = await supabase
        .from('builds')
        .select('*')
        .eq('is_public', true)
        .order('created_at', { ascending: false })
        .limit(limit);
    if (error)
        return null;
    return mapBuildRowsWithPriceHealth(data ?? []);
}
/**
 * The signed-in user's own builds.
 *
 * `null` when there is no database or no session — the dashboard shows its local
 * workspace in that case, rather than pretending to have cloud data.
 */
export async function listMyBuilds(limit = 24) {
    if (!isSupabaseConfigured || !supabase)
        return null;
    const userId = await currentUserId();
    const { data, error } = await supabase
        .from('builds')
        .select('*')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(limit);
    if (error)
        return null;
    return mapBuildRowsWithPriceHealth(data ?? []);
}
