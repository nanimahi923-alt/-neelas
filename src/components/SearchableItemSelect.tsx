import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, Star, X } from 'lucide-react';
import { formatQty, normKey } from '../utils/fifo';
import { inputCls } from './UiPrimitives';

export interface SearchableItemOption {
  id: string;
  name: string;
  category?: string;
  subCategory?: string;
  brand?: string;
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
  getRightMeta,
  disabled = false,
  maxResults = 150,
}: {
  items: T[];
  value: string;
  onSelect: (itemName: string) => void;
  placeholder?: string;
  mappedSet?: Set<string>;
  getRightMeta?: (it: T) => string;
  disabled?: boolean;
  maxResults?: number;
}) {
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearchText('');
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  const filtered = useMemo(() => {
    const ranked = rankItemMatches(items, searchText, (it) => [
      it.category,
      it.subCategory,
      it.brand,
      it.hsnCode,
      it.packSize,
      it.uom,
    ]);
    return ranked.slice(0, maxResults);
  }, [items, searchText, maxResults]);

  useEffect(() => {
    setActiveIdx(0);
  }, [searchText, open]);

  const commitSelection = (itemName: string) => {
    setOpen(false);
    setSearchText('');
    onSelect(itemName);
  };

  const displayValue = open ? searchText : value;
  const effectivePlaceholder = open && value ? `Current: ${value} — type to search...` : placeholder;

  return (
    <div ref={wrapRef} className="relative">
      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
      <input
        ref={inputRef}
        type="text"
        disabled={disabled}
        className={`${inputCls} pl-8 pr-12`}
        value={displayValue}
        placeholder={effectivePlaceholder}
        onFocus={() => {
          if (disabled) return;
          setSearchText('');
          setOpen(true);
        }}
        onChange={(e) => {
          setSearchText(e.target.value);
          if (!open) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) {
            e.preventDefault();
            setOpen(true);
            return;
          }
          if (!open) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIdx((idx) => Math.min(Math.max(0, filtered.length - 1), idx + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIdx((idx) => Math.max(0, idx - 1));
          } else if (e.key === 'Enter') {
            if (filtered[activeIdx]) {
              e.preventDefault();
              commitSelection(filtered[activeIdx].name);
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setOpen(false);
            setSearchText('');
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
            } else {
              setSearchText('');
              setOpen(true);
              inputRef.current?.focus();
            }
          }}
          className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
          title="Toggle item dropdown"
        >
          <ChevronDown className="w-4 h-4" />
        </button>
      </div>

      {open ? (
        <div className="absolute z-40 mt-1 w-full min-w-[260px] max-h-72 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-lg divide-y divide-slate-100">
          <div className="px-2.5 py-1 bg-slate-50 text-[10px] text-slate-500 flex items-center justify-between sticky top-0 z-10 border-b border-slate-100">
            <span>
              {searchText.trim()
                ? `${filtered.length}${filtered.length === maxResults ? '+' : ''} match(es) for "${searchText.trim()}"`
                : `${items.length} item(s) — type any words to filter`}
            </span>
            <span>↑↓ Enter</span>
          </div>
          {filtered.length ? (
            filtered.map((it, idx) => {
              const isSelected = Boolean(value && normKey(it.name) === normKey(value));
              const isActive = idx === activeIdx;
              const isMapped = mappedSet?.has(normKey(it.name));
              const rightLabel = getRightMeta
                ? getRightMeta(it)
                : it.packSize && it.packSize !== 'LOOSE' && it.packQty
                ? `1 ${it.packSize} = ${formatQty(it.packQty)} ${it.packCapacityUom || it.uom || ''}`
                : it.uom || it.unit || '';

              return (
                <button
                  key={it.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitSelection(it.name);
                  }}
                  className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 cursor-pointer ${
                    isActive
                      ? 'bg-teal-50 text-teal-950'
                      : isSelected
                      ? 'bg-emerald-50/70 text-teal-900'
                      : 'text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-medium truncate">
                      {isMapped ? (
                        <Star className="w-3 h-3 text-amber-500 fill-amber-400 shrink-0" />
                      ) : null}
                      <span className="truncate">{it.name}</span>
                    </div>
                    {(it.category || it.brand) ? (
                      <div className="text-[11px] text-slate-500 truncate">
                        {[it.category, it.subCategory, it.brand].filter(Boolean).join(' · ')}
                      </div>
                    ) : null}
                  </div>
                  {rightLabel ? (
                    <span className="text-[11px] text-slate-500 shrink-0 num">{rightLabel}</span>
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
