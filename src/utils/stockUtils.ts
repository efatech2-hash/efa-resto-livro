import type {CommandeItem, MenuItem, RecetteIngredient, StockItem} from '../types/efa';

export const STOCK_UNIT_OPTIONS = [
  'kilo',
  'litre',
  'pièce',
  'sachet',
  'bouteille',
  'carton',
  'boîte',
  'paquet',
  'gramme',
  'verre',
] as const;

export function safeQty(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(',', '.'));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.round(n * 1000) / 1000);
}

export function roundQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 1000) / 1000;
  return Math.abs(rounded) < 1e-9 ? 0 : Math.max(0, rounded);
}

export function formatQty(value: unknown): string {
  const n = safeQty(value);
  return new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  }).format(n);
}

export function formatSignedQty(delta: unknown): string {
  const n = typeof delta === 'number' ? delta : Number(delta);
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return '0';
  const abs = formatQty(Math.abs(n));
  return n > 0 ? `+${abs}` : `-${abs}`;
}

export type StockStatus = 'FINI' | 'BAS' | 'OK';

export function getStockStatus(item: Pick<StockItem, 'quantite' | 'seuil_alerte'>): StockStatus {
  const q = safeQty(item.quantite);
  const seuil = safeQty(item.seuil_alerte);
  if (q <= 0) return 'FINI';
  if (q <= seuil) return 'BAS';
  return 'OK';
}

/**
 * Returns true if a recipe ingredient uses the new per-dish allocation cap.
 * Legacy ingredients created before this feature return false.
 */
export function hasDishAllocation(ing?: Partial<RecetteIngredient> | null): boolean {
  if (!ing) return false;
  return (
    (ing.quantite_destinee_restante !== null && ing.quantite_destinee_restante !== undefined) ||
    (ing.quantite_destinee !== null && ing.quantite_destinee !== undefined)
  );
}

/**
 * Returns the remaining allocated quantity reserved for a dish ingredient,
 * or null if this ingredient is a legacy unallocated link.
 */
export function getDishRemainingAllocation(ing?: Partial<RecetteIngredient> | null): number | null {
  if (!hasDishAllocation(ing)) return null;
  if (ing!.quantite_destinee_restante !== null && ing!.quantite_destinee_restante !== undefined) {
    return safeQty(ing!.quantite_destinee_restante);
  }
  return safeQty(ing!.quantite_destinee);
}

/**
 * Sums remaining allocated quantities across active menus for a given stock item.
 * Optionally excludes a menu ID (when editing that dish's own allocation).
 */
export function getAllocatedTotalForStock(
  stockId: string,
  menus: Array<Pick<MenuItem, 'id' | 'recette'> & {actif?: boolean}>,
  excludeMenuId?: string | null
): number {
  if (!stockId || !Array.isArray(menus) || menus.length === 0) return 0;
  let total = 0;
  for (const m of menus) {
    if (!m || m.actif === false) continue;
    if (excludeMenuId && m.id === excludeMenuId) continue;
    const recipe = Array.isArray(m.recette) ? m.recette : [];
    for (const ing of recipe) {
      if (!ing || ing.stock_id !== stockId) continue;
      const alloc = getDishRemainingAllocation(ing);
      if (alloc !== null && alloc > 0) {
        total += alloc;
      }
    }
  }
  return roundQty(total);
}

export interface StockAllocationSummary {
  total: number;
  allocatedOthers: number;
  freeAvailable: number;
  isOverAllocated: boolean;
  hasAnyAllocation: boolean;
}

/**
 * Computes real stock vs allocated quantities vs free unallocated pool.
 * Never returns negative freeAvailable. Flags isOverAllocated if real stock
 * dropped below the sum of active dish allocations.
 */
export function getStockAllocationSummary(
  stockItem: Pick<StockItem, 'id' | 'quantite'>,
  menus: Array<Pick<MenuItem, 'id' | 'recette'> & {actif?: boolean}>,
  excludeMenuId?: string | null
): StockAllocationSummary {
  const total = safeQty(stockItem.quantite);
  const allocatedOthers = getAllocatedTotalForStock(stockItem.id, menus, excludeMenuId);
  const rawFree = total - allocatedOthers;
  const hasAnyAllocation = allocatedOthers > 0;
  return {
    total,
    allocatedOthers,
    freeAvailable: rawFree > 1e-9 ? roundQty(rawFree) : 0,
    isOverAllocated: allocatedOthers > total + 1e-9,
    hasAnyAllocation,
  };
}

/**
 * Estimates how many servings of a menu item can be made with current stock.
 * Uses the dish's remaining allocated quantity (capped by real stock) when set,
 * or falls back to total real stock for legacy unallocated links.
 * Returns null if the menu item has no valid linked stock ingredient.
 */
export function estimateRemainingServings(
  menu: Pick<MenuItem, 'recette'>,
  stock: StockItem[]
): number | null {
  const recipe = Array.isArray(menu.recette) ? menu.recette : [];
  if (recipe.length === 0) return null;

  const stockMap = new Map(stock.map((s) => [s.id, s]));
  let minServings: number | null = null;

  for (const ing of recipe) {
    if (!ing || !ing.stock_id) continue;
    const needed = safeQty(ing.quantite);
    if (needed <= 0) continue;
    const st = stockMap.get(ing.stock_id);
    if (!st) continue;
    const realAvail = safeQty(st.quantite);
    const allocatedAvail = getDishRemainingAllocation(ing);
    const avail = allocatedAvail !== null ? Math.min(realAvail, allocatedAvail) : realAvail;
    const possible = Math.floor(avail / needed + 1e-9);
    const clamped = Number.isFinite(possible) ? Math.max(0, possible) : 0;
    if (minServings === null || clamped < minServings) {
      minServings = clamped;
    }
  }

  return minServings;
}

export interface StockShortageWarning {
  stockId: string;
  nom: string;
  unite: string;
  needed: number;
  available: number;
  manque: number;
}

/**
 * Calculates ingredient shortages across an order's items without blocking anything.
 * Uses the item's embedded recipe when present; falls back to the live menu's recipe if empty.
 */
export function getInsufficientStockWarnings(
  items: CommandeItem[],
  stock: StockItem[],
  menus: MenuItem[] = []
): StockShortageWarning[] {
  if (!Array.isArray(items) || items.length === 0 || !Array.isArray(stock) || stock.length === 0) {
    return [];
  }

  const stockMap = new Map(stock.map((s) => [s.id, s]));
  const menuMap = new Map(menus.map((m) => [m.id, m]));
  const neededByStock = new Map<string, number>();

  for (const item of items) {
    const qty = safeQty(item.quantite);
    if (qty <= 0) continue;
    const liveMenu = item.menu_id ? menuMap.get(item.menu_id) : undefined;
    const recipe: RecetteIngredient[] =
      Array.isArray(item.recette) && item.recette.length > 0
        ? item.recette
        : Array.isArray(liveMenu?.recette)
        ? liveMenu.recette
        : [];

    for (const ing of recipe) {
      if (!ing || !ing.stock_id) continue;
      const perUnit = safeQty(ing.quantite);
      if (perUnit <= 0) continue;
      const prev = neededByStock.get(ing.stock_id) || 0;
      neededByStock.set(ing.stock_id, roundQty(prev + perUnit * qty));
    }
  }

  const warnings: StockShortageWarning[] = [];
  for (const [stockId, needed] of neededByStock.entries()) {
    const st = stockMap.get(stockId);
    if (!st) continue;
    const available = safeQty(st.quantite);
    if (needed > available + 1e-9) {
      warnings.push({
        stockId,
        nom: st.nom,
        unite: st.unite,
        needed: roundQty(needed),
        available: roundQty(available),
        manque: roundQty(needed - available),
      });
    }
  }

  return warnings;
}

/**
 * Checks whether a stock_mouvements row falls on today's local calendar date.
 */
export function isMovementToday(iso: string): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}
