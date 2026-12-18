import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, Star, X } from 'lucide-react';
import { formatQty, normKey } from '../utils/fifo';
import { inputCls } from './UiPrimitives';

export interface SearchableItemOption {
  id: string;
  name: string;
  category?: string;
  subCategory?: string;
  brand?: string;
  brands?: string[];
  hsnCode?: string;
  packSize?: string;
  packQty?: number;
  packCapacityUom?: string;
  uom?: string;
  unit?: string;
}

/**
 * Multi-word search matcher:
 * Every whitespace-separated token in `query` must appear somewhere across
 * the item's fields (in any order), plus handles compact spacing like "250ml" vs "250 ML".
 */
export function matchesMultiWordQuery(
  query: string,
  ...fields: Array<string | number | undefined | null>
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = fields
    .map((f) => String(f ?? '').trim().toLowerCase())
    .filter(Boolean)
    .join(' ');
  if (!hay) return false;
  if (hay.includes(q)) return true;

  const compactHay = hay.replace(/[^a-z0-9]/g, '');
  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.every((tok) => {
    if (hay.includes(tok)) return true;
    const compactTok = tok.replace(/[^a-z0-9]/g, '');
    return compactTok.length > 0 && compactHay.includes(compactTok);
  });
}

export function scoreItemMatch(
  name: string,
  query: string,
  ...extraFields: Array<string | number | undefined | null>
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const nm = (name || '').trim().toLowerCase();
  if (nm === q) return 0;
  if (nm.startsWith(q)) return 1;
  if (nm.includes(q)) return 2;
  if (matchesMultiWordQuery(q, nm)) return 3;
  if (matchesMultiWordQuery(q, nm, ...extraFields)) return 4;
  return 99;
}

export function rankItemMatches<T extends { name: string }>(
  items: T[],
  query: string,
  getExtra?: (it: T) => Array<string | number | undefined | null>
): T[] {
  const q = query.trim();
  if (!q) return items;
  const scored: { item: T; score: number }[] = [];
  for (const it of items) {
    const extra = getExtra ? getExtra(it) : [];
    const sc = scoreItemMatch(it.name, q, ...extra);
    if (sc < 99) scored.push({ item: it, score: sc });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.map((s) => s.item);
}

export function SearchableItemSelect<T extends SearchableItemOption>({
  items,
  value,
  onSelect,
  placeholder = 'Type item name (1 or more words)...',
  mappedSet,
  addedSet,
  getRightMeta,
  disabled = false,
  maxResults = 120,
}: {
  items: T[];
  value: string;
  onSelect: (itemName: string) => void;
  placeholder?: string;
  mappedSet?: Set<string>;
  addedSet?: Set<string>;
  getRightMeta?: (it: T) => string;
  disabled?: boolean;
  maxResults?: number;
}) {
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [isFiltering, setIsFiltering] = useState(false);
  const [hasNavigated, setHasNavigated] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearchText('');
        setIsFiltering(false);
        setHasNavigated(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  const { visible: filtered, totalCount: totalMatchCount } = useMemo(() => {
    if (!open) return { visible: [] as T[], totalCount: items.length };
    const activeQuery = isFiltering ? searchText : '';
    const ranked = rankItemMatches(items, activeQuery, (it) => [
      it.category,
      it.subCategory,
      it.brand,
      ...(it.brands || []),
      it.hsnCode,
      it.packSize,
      it.uom,
    ]);
    if (!activeQuery.trim() && addedSet && addedSet.size > 0) {
      const notAdded: T[] = [];
      const alreadyAdded: T[] = [];
      for (const it of ranked) {
        if (addedSet.has(normKey(it.name))) alreadyAdded.push(it);
        else notAdded.push(it);
      }
      const ordered = [...notAdded, ...alreadyAdded];
      return { visible: ordered.slice(0, maxResults), totalCount: ordered.length };
    }
    return { visible: ranked.slice(0, maxResults), totalCount: ranked.length };
  }, [open, items, searchText, isFiltering, addedSet, maxResults]);

  useEffect(() => {
    if (!open) return;
    if (!isFiltering && value) {
      const idx = filtered.findIndex((it) => normKey(it.name) === normKey(value));
      setActiveIdx(idx >= 0 ? idx : 0);
    } else {
      setActiveIdx(0);
    }
    setHasNavigated(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText, isFiltering, open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const row = listRef.current.querySelector<HTMLElement>(`[data-item-idx="${activeIdx}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  const commitSelection = (itemName: string) => {
    setOpen(false);
    setSearchText('');
    setIsFiltering(false);
    setHasNavigated(false);
    onSelect(itemName);
  };

  const openDropdown = (selectAll: boolean) => {
    if (disabled) return;
    setSearchText(value || '');
    setIsFiltering(false);
    setHasNavigated(false);
    setOpen(true);
    if (selectAll && value) {
      requestAnimationFrame(() => {
        inputRef.current?.select();
      });
    }
  };

  const displayValue = open ? searchText : value;
  const remainingCount = useMemo(() => {
    if (!open || !addedSet || addedSet.size === 0) return items.length;
    return items.filter((it) => !addedSet.has(normKey(it.name))).length;
  }, [open, items, addedSet]);

  return (
    <div ref={wrapRef} className="relative">
      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
      <input
        ref={inputRef}
        type="text"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        disabled={disabled}
        className={`${inputCls} pl-8 pr-12`}
        value={displayValue}
        placeholder={placeholder}
        onFocus={() => {
          openDropdown(true);
        }}
        onChange={(e) => {
          setSearchText(e.target.value);
          setIsFiltering(true);
          setHasNavigated(false);
          if (!open) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) {
            e.preventDefault();
            openDropdown(false);
            return;
          }
          if (!open) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHasNavigated(true);
            setActiveIdx((idx) => Math.min(Math.max(0, filtered.length - 1), idx + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHasNavigated(true);
            setActiveIdx((idx) => Math.max(0, idx - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (!isFiltering && !hasNavigated && value) {
              setOpen(false);
              setSearchText('');
              return;
            }
            if (filtered[activeIdx]) {
              commitSelection(filtered[activeIdx].name);
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setOpen(false);
            setSearchText('');
            setIsFiltering(false);
            setHasNavigated(false);
            inputRef.current?.blur();
          }
        }}
      />
      <div className="absolute right-2 top-2 flex items-center gap-0.5">
        {value || searchText ? (
          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => {
              e.preventDefault();
              setSearchText('');
              setIsFiltering(false);
              setHasNavigated(false);
              onSelect('');
              setOpen(true);
              inputRef.current?.focus();
            }}
            className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
            title="Clear selected item"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        ) : null}
        <button
          type="button"
          disabled={disabled}
          onMouseDown={(e) => {
            e.preventDefault();
            if (open) {
              setOpen(false);
              setSearchText('');
              setIsFiltering(false);
              setHasNavigated(false);
            } else {
              inputRef.current?.focus();
              openDropdown(true);
            }
          }}
          className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
          title="Toggle item list"
        >
          <ChevronDown className="w-4 h-4" />
        </button>
      </div>

      {open ? (
        <div
          ref={listRef}
          className="absolute z-40 mt-1 w-full min-w-[280px] max-h-80 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-lg divide-y divide-slate-100"
        >
          <div className="px-2.5 py-1 bg-slate-50 text-[10px] text-slate-500 flex items-center justify-between sticky top-0 z-10 border-b border-slate-100">
            <span>
              {isFiltering && searchText.trim()
                ? totalMatchCount > filtered.length
                  ? `Showing ${filtered.length} of ${totalMatchCount} match(es) — type more to narrow`
                  : `${totalMatchCount} match(es) for "${searchText.trim()}"`
                : addedSet && addedSet.size > 0
                ? `${remainingCount} remaining (${items.length} total) — scroll or type to search`
                : totalMatchCount > filtered.length
                ? `Showing ${filtered.length} of ${totalMatchCount} item(s) — type to search`
                : `${items.length} item(s) — scroll list or type to search`}
            </span>
            <span>↑↓ Enter</span>
          </div>
          {filtered.length ? (
            filtered.map((it, idx) => {
              const isSelected = Boolean(value && normKey(it.name) === normKey(value));
              const isActive = idx === activeIdx;
              const isMapped = mappedSet?.has(normKey(it.name));
              const isAdded = addedSet?.has(normKey(it.name));
              const rightLabel = getRightMeta
                ? getRightMeta(it)
                : [
                    it.category,
                    it.packSize && it.packSize !== 'LOOSE' && it.packQty
                      ? `1 ${it.packSize} = ${formatQty(it.packQty)} ${it.packCapacityUom || it.uom || ''}`
                      : it.uom || it.unit || '',
                  ]
                    .filter(Boolean)
                    .join(' · ');

              return (
                <button
                  key={it.id}
                  data-item-idx={idx}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitSelection(it.name);
                  }}
                  className={`w-full text-left px-3 py-1.5 text-sm flex items-center justify-between gap-2 cursor-pointer ${
                    isActive
                      ? 'bg-teal-50 text-teal-950'
                      : isSelected
                      ? 'bg-emerald-50/70 text-teal-900'
                      : isAdded
                      ? 'bg-slate-50/60 text-slate-500 hover:bg-slate-100'
                      : 'text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 flex-1 flex items-center gap-1.5">
                    {isMapped ? (
                      <Star className="w-3 h-3 text-amber-500 fill-amber-400 shrink-0" />
                    ) : null}
                    <span className="font-medium truncate">{it.name}</span>
                    {isAdded ? (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-medium bg-emerald-100 text-emerald-800 rounded shrink-0">
                        <Check className="w-2.5 h-2.5" />
                        Added
                      </span>
                    ) : null}
                  </div>
                  {rightLabel ? (
                    <span className="text-[11px] text-slate-500 shrink-0 num max-w-[45%] truncate">
                      {rightLabel}
                    </span>
                  ) : null}
                </button>
              );
            })
          ) : (
            <div className="px-3 py-3 text-xs text-slate-500">
              No items match &quot;{searchText}&quot;. Try fewer words or check Item Master.
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
