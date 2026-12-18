import { clampStr, SubcollectionName } from '../services/firestoreService';
import type { ItemDoc, RecipeDoc, RecipeLine } from '../types/inventory';
import { nextLegacyId, normKey, sanitizeDocId } from './fifo';
import { resolveStandardCategoryTarget, STANDARD_HOTEL_TAXONOMY } from './itemClassification';

export const REFERENCE_CATEGORIES = [
  'VEGETABLES',
  'GROCERY',
  'SPICES',
  'FRESH FRUITS',
  'BEVERAGES',
  'HK MATERIALS',
  'PACKING MATERIALS',
  'DRY FRUITS AND NUTS',
  'SYRUPS',
  'CHEESE AND FROZEN ITEMS',
  'OILS',
  'CHICKEN',
  'STATIONERY',
  'SEA FOODS',
  'JUICES',
  'MUTTON',
  'EGGS',
  'DAIRY PRODUCTS',
  'HERBS & FLOWERS',
  'SAUCES AND CONDIMENTS',
  'CANNED FOODS',
];

const AUDITED_ITEMS: [string, string][] = [
  ['2 3 PLASTO PACK', 'PACKING MATERIALS'],
  ['A3 PAPER', 'STATIONERY'],
  ['A4 PAPER', 'STATIONERY'],
  ['ACETO DI UVA ROSSO RED GRAPE VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['ADAPTER', 'HK MATERIALS'],
  ['ALL OUT ULTRA', 'HK MATERIALS'],
  ['ALMOND', 'DRY FRUITS AND NUTS'],
  ['ALMOND FLOUR', 'DRY FRUITS AND NUTS'],
  ['ALPHONOSO MANGO PULP', 'CANNED FOODS'],
  ['AMUL GOLD MILK', 'DAIRY PRODUCTS'],
  ['ANAPURNA PAPAD', 'GROCERY'],
  ['APRICOT SEEDLESS', 'DRY FRUITS AND NUTS'],
  ['BAKED BEANS', 'CANNED FOODS'],
  ['BAKING POWDER', 'GROCERY'],
  ['BAKING SODA', 'GROCERY'],
  ['BALSAMIC VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['BAMBOO SHOOTS', 'CANNED FOODS'],
  ['BAY LEAF', 'SPICES'],
  ['BBQ SAUCE', 'SAUCES AND CONDIMENTS'],
  ['BIOVEN INGREDIENTS', 'GROCERY'],
  ['BLACK CHANA 1000GM', 'GROCERY'],
  ['BLACK CHANA 2000GM', 'GROCERY'],
  ['BLACK MUSTARD', 'SPICES'],
  ['BLACK OLIVE SLICED', 'CANNED FOODS'],
  ['BLACK PEPPER', 'SPICES'],
  ['BLACK PITTED OLIVES', 'CANNED FOODS'],
  ['BLACK SALT', 'GROCERY'],
  ['BLACK URAD DAL', 'GROCERY'],
  ['BREAD CRUMBS', 'GROCERY'],
  ['BUCKWHEAT NOODLES SHOBA NOODLES', 'GROCERY'],
  ['BUTTER PAPER', 'PACKING MATERIALS'],
  ['BUTTERFLY BLUE PEA', 'HERBS & FLOWERS'],
  ['CAJUN SEASONONING POWDER', 'SPICES'],
  ['CALCULATER', 'STATIONERY'],
  ['CALLABUT DRAK CHOCALTE', 'GROCERY'],
  ['CAPERBERRIES', 'CANNED FOODS'],
  ['CAPERS', 'CANNED FOODS'],
  ['CASH VOCHOUR BLACK', 'STATIONERY'],
  ['CASH VOCHOUR GREEN', 'STATIONERY'],
  ['CASH VOCHOUR RED', 'STATIONERY'],
  ['CASHEW', 'DRY FRUITS AND NUTS'],
  ['CHANA DAL', 'GROCERY'],
  ['CHANA MASALA', 'SPICES'],
  ['CHAT MASALA', 'SPICES'],
  ['CHIKING VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['CHILLI BEAN SACUE', 'SAUCES AND CONDIMENTS'],
  ['CHILLI GARLIC SAUCE', 'SAUCES AND CONDIMENTS'],
  ['CINAMON STICK ROLLED', 'SPICES'],
  ['CLOVES', 'SPICES'],
  ['COCOA POWDER', 'GROCERY'],
  ['COCONUT MILK', 'CANNED FOODS'],
  ['COFFEE SUGAR DAMERA', 'GROCERY'],
  ['COKE CAN', 'BEVERAGES'],
  ['COUSCOUS', 'GROCERY'],
  ['CREAM CHEESE', 'CHEESE AND FROZEN ITEMS'],
  ['CRYSTAL SALT', 'GROCERY'],
  ['DALDA', 'OILS'],
  ['DARK SOY SAUCE', 'SAUCES AND CONDIMENTS'],
  ['DHANIYA', 'SPICES'],
  ['DIMSUM FLOUR', 'GROCERY'],
  ['DRIED AMLA', 'DRY FRUITS AND NUTS'],
  ['DRY COCONUT', 'DRY FRUITS AND NUTS'],
  ['ELDER FLOWER SYRUP', 'SYRUPS'],
  ['ERASER', 'STATIONERY'],
  ['FLOUR', 'GROCERY'],
  ['FRESH CREAM', 'DAIRY PRODUCTS'],
  ['FRIE PAPAD', 'GROCERY'],
  ['GHEE', 'OILS'],
  ['GHERKIN IN SYTHETIC VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['GLUCOSE SYRUP', 'GROCERY'],
  ['GLUTINOUS RICE FLOUR', 'GROCERY'],
  ['GOLDEN CURRY', 'SPICES'],
  ['GREEN CARDAMOM', 'SPICES'],
  ['GREEN PITTED OLIVES', 'CANNED FOODS'],
  ['GROUND NUT PALLI', 'DRY FRUITS AND NUTS'],
  ['GUCHI MUSHROOM', 'VEGETABLES'],
  ['GUNDU MIRCHI', 'SPICES'],
  ['GUNDU PAPPU', 'GROCERY'],
  ['GUNTUR MIRCHI', 'SPICES'],
  ['GUVA', 'JUICES'],
  ['HIGHLIGHTER', 'STATIONERY'],
  ['HOISION SAUCE', 'SAUCES AND CONDIMENTS'],
  ['HONEY', 'GROCERY'],
  ['IDLY RAVVA', 'GROCERY'],
  ['ISOMALT', 'GROCERY'],
  ['ITALIAN GOURMET OREGANO', 'SPICES'],
  ['JAGGERY', 'GROCERY'],
  ['JAGGERY POWDER', 'GROCERY'],
  ['JAPANESE MAYONNAISE', 'SAUCES AND CONDIMENTS'],
  ['JAVITHRI', 'SPICES'],
  ['KAJU 2 PCS', 'DRY FRUITS AND NUTS'],
  ['KASHIMIRI CHILLI POWDER', 'SPICES'],
  ['KASHMIRI CHILLI', 'SPICES'],
  ['KASUNDI MUSTARD SAUCE', 'SAUCES AND CONDIMENTS'],
  ['KEER', 'GROCERY'],
  ['KEORA WATER 250ML', 'BEVERAGES'],
  ['KEORA WATER 500ML', 'BEVERAGES'],
  ['KHAS KHAS', 'SPICES'],
  ['KISS MISS', 'DRY FRUITS AND NUTS'],
  ['KISSMISS', 'DRY FRUITS AND NUTS'],
  ['LAPSANG SOUCHONG SMOKE BLACK TEA', 'BEVERAGES'],
  ['LASANIA PASTA', 'GROCERY'],
  ['LECTIN POWDER', 'GROCERY'],
  ['LIGHT SOY SAUCE', 'SAUCES AND CONDIMENTS'],
  ['LIME SEASONING POWDER', 'SPICES'],
  ['LPG ADAPTER', 'HK MATERIALS'],
  ['MADRAS CURRY POWDER', 'SPICES'],
  ['MAIDHA', 'GROCERY'],
  ['MARKER BLACK', 'STATIONERY'],
  ['MARKER RED', 'STATIONERY'],
  ['MARTHI MOGA', 'SPICES'],
  ['MEAT KA MASALA', 'SPICES'],
  ['METHULU', 'SPICES'],
  ['MIRIN VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['MUSTARD OIL', 'OILS'],
  ['MUSTERD OIL', 'OILS'],
  ['NITRO CHARGES', 'HK MATERIALS'],
  ['NON RETURNABLE GATE PASS', 'STATIONERY'],
  ['ORAGANIC PALM SUGAR', 'GROCERY'],
  ['PACCHERI PASTA DECECCO', 'GROCERY'],
  ['PANCAKE SYRUP', 'SYRUPS'],
  ['PAPAD MASALA', 'SPICES'],
  ['PAPER PUNCH', 'STATIONERY'],
  ['PAPRIKA POWDER', 'SPICES'],
  ['PAYMENTS RECIPTS NORMAL', 'STATIONERY'],
  ['PENCIL', 'STATIONERY'],
  ['PENNE PASTA', 'GROCERY'],
  ['PEPPER SAUCE', 'SAUCES AND CONDIMENTS'],
  ['PERI WATER', 'BEVERAGES'],
  ['PIRI PIRI SEASONING POWDER', 'SPICES'],
  ['PISTA 1000GM', 'DRY FRUITS AND NUTS'],
  ['PISTA 550GM', 'DRY FRUITS AND NUTS'],
  ['PLUM SAUCE', 'SAUCES AND CONDIMENTS'],
  ['RED CHERRY', 'CANNED FOODS'],
  ['RED CHILLI POWDER', 'SPICES'],
  ['RED DAL', 'GROCERY'],
  ['RED LOTUS', 'GROCERY'],
  ['RED PEN', 'STATIONERY'],
  ['RED RAJMA', 'GROCERY'],
  ['REFINED SUGAR', 'GROCERY'],
  ['REGIRSTER BOOKS 200 PAGES', 'STATIONERY'],
  ['REGIRSTER BOOKS 500 PAGES', 'STATIONERY'],
  ['RETURNABLE GATE PASS', 'STATIONERY'],
  ['RICE COOKING SEASONING VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['RICE CRISPIES 2 3MM', 'GROCERY'],
  ['RICE STICK 5MM', 'GROCERY'],
  ['RICE VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['RICOTTA CHEESE', 'CHEESE AND FROZEN ITEMS'],
  ['ROASTED NORI SHEET', 'GROCERY'],
  ['ROSE PETAL', 'SPICES'],
  ['ROSE WATER 250ML', 'BEVERAGES'],
  ['ROSE WATER 500ML', 'BEVERAGES'],
  ['SAKE VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['SALAD OIL', 'OILS'],
  ['SALT', 'GROCERY'],
  ['SANGRI', 'VEGETABLES'],
  ['SHAO HUA COOKING VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['SHARPENER', 'STATIONERY'],
  ['SODA', 'BEVERAGES'],
  ['SOYA CHUNKS', 'GROCERY'],
  ['SPAGHATI PASTA', 'GROCERY'],
  ['SPICY BLACK BEAN SAUCE', 'SAUCES AND CONDIMENTS'],
  ['SPRITE', 'BEVERAGES'],
  ['SPRITE CAN', 'BEVERAGES'],
  ['SRIRACHA HOT CHILLI SAUCE', 'SAUCES AND CONDIMENTS'],
  ['STAFF RICE', 'GROCERY'],
  ['STAPLES 10 1 MM', 'STATIONERY'],
  ['STAPLES 24 6 1M', 'STATIONERY'],
  ['STAR ANISE', 'SPICES'],
  ['STONE FLOWER', 'SPICES'],
  ['STRAW MUSHROOM', 'VEGETABLES'],
  ['SUGAR', 'GROCERY'],
  ['SUSHI RICE', 'GROCERY'],
  ['SYNTHETIC VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['TAMARIND', 'GROCERY'],
  ['TEA POWDER', 'BEVERAGES'],
  ['TERIYAKI SAUCE', 'SAUCES AND CONDIMENTS'],
  ['TFB FLOUR', 'GROCERY'],
  ['TOFU', 'GROCERY'],
  ['TOGARASHI', 'SPICES'],
  ['TOMATO PUREE', 'SAUCES AND CONDIMENTS'],
  ['TOOR DAL', 'GROCERY'],
  ['TURMERIC POWDER', 'SPICES'],
  ['UDON NOODLE', 'GROCERY'],
  ['VANILA FLOUR FLAVOUR 2000', 'GROCERY'],
  ['VANILLA POWDER', 'GROCERY'],
  ['VE TSIN GOURMET POWDER', 'SPICES'],
  ['VEG BROTH POWDER', 'GROCERY'],
  ['VEG GELATINE', 'GROCERY'],
  ['VEGETARIAN MOCK DUCK', 'GROCERY'],
  ['VINAGRE DE JEREZ SHERRY VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['WASABI', 'SPICES'],
  ['WASABI POWDER', 'SPICES'],
  ['WATERCHESTUNT', 'VEGETABLES'],
  ['WATERMELON SEEDS', 'DRY FRUITS AND NUTS'],
  ['WHEAT STARCH', 'GROCERY'],
  ['WHISLTE', 'STATIONERY'],
  ['WHITE BOARD DUSTER', 'STATIONERY'],
  ['WHITE INK CORRECTION PEN', 'STATIONERY'],
  ['WHITE WINE VINEGAR', 'SAUCES AND CONDIMENTS'],
  ['WHOLE PEELED TOMATO 2500GM', 'CANNED FOODS'],
  ['WHOLE PEELED TOMATO 2650GM', 'CANNED FOODS'],
  ['WHOLE WHEAT', 'GROCERY'],
  ['WORECESTER SAUCE L P SAUCE', 'SAUCES AND CONDIMENTS'],
  ['YELLOW BEAN SAUCE', 'SAUCES AND CONDIMENTS'],
  ['YELLOW MUSTARD', 'SPICES'],
];

function inferUom(name: string, cat: string): string {
  const n = normKey(name);
  if (cat === 'OILS' || cat === 'SYRUPS' || cat === 'JUICES' || n.includes('WATER') || n.includes('VINEGAR') || n.includes('SAUCE') || n.includes('MILK')) {
    return 'LTR';
  }
  if (cat === 'STATIONERY' || n.includes('CAN') || n.includes('PACK') || n.includes('PAPER') || n.includes('ADAPTER')) {
    return 'NOS';
  }
  return 'KG';
}

export function buildStarterCatalogOps(): {
  sub: SubcollectionName;
  docId: string;
  data: Record<string, unknown>;
}[] {
  const ops: { sub: SubcollectionName; docId: string; data: Record<string, unknown> }[] = [];

  let catIdx = 1;
  STANDARD_HOTEL_TAXONOMY.forEach((grp) => {
    ops.push({
      sub: 'categories',
      docId: sanitizeDocId(`cat_${normKey(grp.primaryName)}`),
      data: {
        legacyId: catIdx++,
        name: clampStr(grp.primaryName, 120),
        parentCategory: '',
        itemNature: grp.nature,
      },
    });
    grp.subCategories.forEach((sub) => {
      ops.push({
        sub: 'categories',
        docId: sanitizeDocId(`cat_${normKey(sub.name)}`),
        data: {
          legacyId: catIdx++,
          name: clampStr(sub.name, 120),
          parentCategory: grp.primaryName,
          itemNature: sub.nature || grp.nature,
        },
      });
    });
  });

  AUDITED_ITEMS.forEach(([name, rawCategory], idx) => {
    const uom = inferUom(name, rawCategory);
    const resolved = resolveStandardCategoryTarget(rawCategory, name);
    const category = resolved ? resolved.category : 'PROVISION';
    const subCategory = resolved ? resolved.subCategory : rawCategory;
    const itemNature = resolved?.nature;
    ops.push({
      sub: 'items',
      docId: sanitizeDocId(`item_${normKey(name)}`),
      data: {
        legacyId: idx + 1,
        name: clampStr(name, 180),
        department: '',
        brand: '',
        category: clampStr(category, 120),
        ...(subCategory ? { subCategory: clampStr(subCategory, 120) } : {}),
        ...(itemNature ? { itemNature } : {}),
        packSize: 'LOOSE',
        packQty: 1,
        packCapacityUom: uom,
        uom,
        unit: uom,
        gst: 0,
        minStock: 0,
        minStockUnit: uom,
      },
    });
  });

  return ops;
}

export interface StandardRecipeIngredientSpec {
  defaultName: string;
  aliases: string[];
  qty: number;
  uom: string;
  baseUom: string;
  rawCategory: string;
}

export interface StandardRecipePreset {
  key: string;
  name: string;
  subtitle: string;
  recipeType: 'MENU' | 'SUB';
  defaultSellingPrice: number;
  yieldQty: number;
  yieldUom: string;
  ingredients: StandardRecipeIngredientSpec[];
}

export const STANDARD_RECIPE_PRESETS: StandardRecipePreset[] = [
  {
    key: 'apollo_fish_starter',
    name: 'APOLLO FISH STARTER',
    subtitle: 'Hyderabadi crispy boneless fish tossed in garlic, curry leaves & yogurt spice tempering (1 Plate / Portion)',
    recipeType: 'MENU',
    defaultSellingPrice: 320,
    yieldQty: 1,
    yieldUom: 'NOS',
    ingredients: [
      {
        defaultName: 'BONELESS FISH',
        aliases: [
          'BONELESS FISH',
          'BASA FISH',
          'BASA FILLET',
          'APOLLO FISH',
          'FISH BONELESS',
          'KORAMEENU',
          'MURREL FISH',
          'FISH FILLET',
          'BASA',
          'FISH',
        ],
        qty: 200,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'SEA FOOD',
      },
      {
        defaultName: 'GINGER GARLIC PASTE',
        aliases: ['GINGER GARLIC PASTE', 'GG PASTE'],
        qty: 10,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'LEMON',
        aliases: ['LEMON JUICE', 'LEMON', 'LIME', 'NIMMAKAYA'],
        qty: 10,
        uom: 'ML',
        baseUom: 'LTR',
        rawCategory: 'VEGETABLES',
      },
      {
        defaultName: 'RED CHILLI POWDER',
        aliases: ['RED CHILLI POWDER', 'CHILLI POWDER', 'KASHIMIRI CHILLI POWDER', 'KASHMIRI CHILLI POWDER'],
        qty: 5,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'TURMERIC POWDER',
        aliases: ['TURMERIC POWDER', 'HALDI', 'PASUPU'],
        qty: 2,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'SALT',
        aliases: ['SALT', 'CRYSTAL SALT', 'TABLE SALT'],
        qty: 4,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'CORN FLOUR',
        aliases: ['CORN FLOUR', 'CORNFLOUR', 'CORN STARCH'],
        qty: 25,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'MAIDHA',
        aliases: ['MAIDHA', 'MAIDA', 'REFINED FLOUR', 'ALL PURPOSE FLOUR', 'FLOUR'],
        qty: 15,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'EGG',
        aliases: ['EGG', 'EGGS', 'WHOLE EGG'],
        qty: 0.5,
        uom: 'NOS',
        baseUom: 'NOS',
        rawCategory: 'POULTRY',
      },
      {
        defaultName: 'COOKING OIL',
        aliases: ['COOKING OIL', 'SUNFLOWER OIL', 'REFINED OIL', 'SALAD OIL', 'OIL'],
        qty: 50,
        uom: 'ML',
        baseUom: 'LTR',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'GARLIC',
        aliases: ['GARLIC', 'PEELED GARLIC', 'GARLIC PEELED'],
        qty: 15,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'VEGETABLES',
      },
      {
        defaultName: 'GREEN CHILLI',
        aliases: ['GREEN CHILLI', 'GREEN CHILLIES', 'MIRCHI'],
        qty: 10,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'VEGETABLES',
      },
      {
        defaultName: 'CURRY LEAVES',
        aliases: ['CURRY LEAVES', 'KARIVEPAKU'],
        qty: 5,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'VEGETABLES',
      },
      {
        defaultName: 'ONION',
        aliases: ['ONION', 'ONIONS'],
        qty: 20,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'VEGETABLES',
      },
      {
        defaultName: 'CURD',
        aliases: ['CURD', 'YOGURT', 'DAHI'],
        qty: 30,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'CORIANDER POWDER',
        aliases: ['CORIANDER POWDER', 'DHANIYA POWDER', 'DHANIYA'],
        qty: 3,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'JEERA POWDER',
        aliases: ['JEERA POWDER', 'CUMIN POWDER', 'JEERA'],
        qty: 2,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'GARAM MASALA',
        aliases: ['GARAM MASALA', 'GARAM MASALA POWDER'],
        qty: 2,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'BLACK PEPPER',
        aliases: ['BLACK PEPPER', 'PEPPER POWDER', 'BLACK PEPPER POWDER'],
        qty: 2,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'GROCERY',
      },
      {
        defaultName: 'CORIANDER LEAVES',
        aliases: ['CORIANDER LEAVES', 'KOTHIMEERA', 'FRESH CORIANDER'],
        qty: 5,
        uom: 'G',
        baseUom: 'KG',
        rawCategory: 'VEGETABLES',
      },
    ],
  },
];

export function buildPresetRecipePlan(
  preset: StandardRecipePreset,
  existingItems: ItemDoc[],
  existingRecipes: RecipeDoc[]
): {
  lines: RecipeLine[];
  matchedCount: number;
  missingItemNames: string[];
  missingItemOps: { sub: SubcollectionName; docId: string; data: Record<string, unknown> }[];
  existingRecipe: RecipeDoc | undefined;
} {
  const byKey = new Map<string, ItemDoc>();
  for (const it of existingItems) {
    const k = normKey(it.name);
    if (k && !byKey.has(k)) byKey.set(k, it);
  }

  let nextItemLegacyId = nextLegacyId(existingItems);
  const lines: RecipeLine[] = [];
  const missingItemNames: string[] = [];
  const missingItemOps: { sub: SubcollectionName; docId: string; data: Record<string, unknown> }[] = [];
  const queuedMissingKeys = new Set<string>();
  let matchedCount = 0;

  for (const ing of preset.ingredients) {
    let matched: ItemDoc | undefined;
    for (const alias of ing.aliases) {
      const hit = byKey.get(normKey(alias));
      if (hit) {
        matched = hit;
        break;
      }
    }

    if (matched) {
      matchedCount++;
      lines.push({
        item: matched.name,
        qty: ing.qty,
        uom: ing.uom,
        lineType: 'ITEM',
      });
    } else {
      const cleanName = clampStr(ing.defaultName, 180);
      const nk = normKey(cleanName);
      lines.push({
        item: cleanName,
        qty: ing.qty,
        uom: ing.uom,
        lineType: 'ITEM',
      });
      if (!queuedMissingKeys.has(nk)) {
        queuedMissingKeys.add(nk);
        missingItemNames.push(cleanName);
        const resolved = resolveStandardCategoryTarget(ing.rawCategory, cleanName);
        const category = resolved ? resolved.category : 'PROVISION';
        const subCategory = resolved ? resolved.subCategory : ing.rawCategory;
        const itemNature = resolved?.nature;
        missingItemOps.push({
          sub: 'items',
          docId: sanitizeDocId(`item_${nk}`),
          data: {
            legacyId: nextItemLegacyId++,
            name: cleanName,
            department: '',
            brand: '',
            category: clampStr(category, 120),
            ...(subCategory ? { subCategory: clampStr(subCategory, 120) } : {}),
            ...(itemNature ? { itemNature } : {}),
            packSize: 'LOOSE',
            packQty: 1,
            packCapacityUom: ing.baseUom,
            uom: ing.baseUom,
            unit: ing.baseUom,
            gst: 0,
            minStock: 0,
            minStockUnit: ing.baseUom,
          },
        });
      }
    }
  }

  const existingRecipe = existingRecipes.find((r) => normKey(r.name) === normKey(preset.name));
  return {
    lines,
    matchedCount,
    missingItemNames,
    missingItemOps,
    existingRecipe,
  };
}

