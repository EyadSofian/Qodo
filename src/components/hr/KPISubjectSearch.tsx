import { useEffect, useId, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import type { KPIOdooEmployee } from '../../lib/kpi';
import { cx } from '../../lib/utils';
import { Spinner } from '../ui';

function displayName(employee: KPIOdooEmployee, lang: 'ar' | 'en') {
  return (lang === 'ar' ? employee.nameArabic : employee.nameEnglish) || employee.odooName;
}

export function KPISubjectSearch({
  lang, templateId, value, onChange,
}: {
  lang: 'ar' | 'en';
  templateId: string;
  value: KPIOdooEmployee | null;
  onChange: (value: KPIOdooEmployee | null) => void;
}) {
  const l = (ar: string, en: string) => (lang === 'en' ? en : ar);
  const inputId = useId();
  const listId = `${inputId}-results`;
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [response, setResponse] = useState<{ key: string; employees: KPIOdooEmployee[]; error: string } | null>(null);
  const term = query.trim();
  const searching = open && !value && term.length >= 2 && Boolean(templateId);
  const key = searching ? new URLSearchParams({ templateId, q: term }).toString() : '';
  const result = response?.key === key ? response : null;
  const employees = result?.employees ?? [];
  const showResults = searching && employees.length > 0;

  useEffect(() => {
    if (!key) return;
    let ignore = false;
    const timer = window.setTimeout(() => {
      api.get<{ employees: KPIOdooEmployee[] }>(`/kpi/subjects?${key}`).then(
        ({ employees }) => { if (!ignore) setResponse({ key, employees, error: '' }); },
        (error) => { if (!ignore) setResponse({ key, employees: [], error: errorMessage(error, lang) }); },
      );
    }, 200);
    return () => {
      ignore = true;
      window.clearTimeout(timer);
    };
  }, [key, lang]);

  useEffect(() => {
    if (showResults && active >= 0) {
      document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [active, listId, showResults]);

  const pick = (employee: KPIOdooEmployee) => {
    setQuery(displayName(employee, lang));
    setOpen(false);
    setActive(-1);
    onChange(employee);
  };

  return (
    <div>
      <label htmlFor={inputId} className="label">
        {l('الموظف في Odoo', 'Odoo employee')}
      </label>
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
        <input
          id={inputId}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showResults}
          aria-controls={showResults ? listId : undefined}
          aria-activedescendant={showResults && active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          className="field ps-10 pe-10"
          dir="auto"
          placeholder={l('ابحث بالاسم بالعربي أو الإنجليزي…', 'Search by name in Arabic or English…')}
          value={value ? displayName(value, lang) : query}
          onFocus={() => { setFocused(true); setOpen(true); }}
          onBlur={() => { setFocused(false); setOpen(false); setActive(-1); }}
          onChange={(event) => {
            onChange(null);
            setQuery(event.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' && searching) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              setActive(-1);
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (value || term.length < 2) return;
              event.preventDefault();
              setOpen(true);
              if (employees.length) setActive((index) => event.key === 'ArrowDown'
                ? Math.min(index + 1, employees.length - 1)
                : index < 0 ? employees.length - 1 : Math.max(index - 1, 0));
            }
            if (event.key === 'Enter' && showResults) {
              const employee = employees[Math.max(active, 0)];
              if (employee) {
                event.preventDefault();
                pick(employee);
              }
            }
          }}
        />
        {value && <Check size={17} className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-status-ok" aria-hidden="true" />}
        {searching && !result && <Spinner size={16} className="pointer-events-none absolute end-3 top-3 text-ink-faint" />}
      </div>

      {showResults && (
        <ul id={listId} role="listbox" aria-label={l('نتائج البحث في Odoo', 'Odoo search results')} className="mt-1.5 max-h-52 overflow-y-auto rounded-xl border border-surface-line bg-white p-1">
          {employees.map((employee, index) => {
            const details = [employee.title, employee.department].filter(Boolean).join(' · ');
            return (
              <li
                id={`${listId}-${index}`}
                key={employee.odooId}
                role="option"
                aria-selected={index === active}
                className={cx('flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2.5 py-1.5 text-start', index === active ? 'bg-brand-50' : 'hover:bg-surface-sunken')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(employee)}
              >
                <span className="min-w-0 flex-1">
                  <b dir="auto" className="block truncate text-[13px] text-navy">{displayName(employee, lang)}</b>
                  {details && <span dir="auto" className="block truncate text-[11px] text-ink-muted">{details}</span>}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-ink-muted" dir="ltr">#{employee.employeeCode}</span>
              </li>
            );
          })}
        </ul>
      )}

      <p role="status" className={cx('mt-1 text-xs', result?.error ? 'text-status-bad' : 'text-ink-muted', !value && (!focused || showResults) && 'sr-only')}>
        {value
          ? [value.title, value.department, `#${value.employeeCode}`].filter(Boolean).join(' · ')
          : searching
            ? result?.error || (showResults
              ? l(`${employees.length} نتيجة`, `${employees.length} results`)
              : result ? l('مفيش موظفين مطابقين للاسم في نطاق القالب ده.', 'No matching employees in this template’s scope.') : l('جاري البحث في Odoo…', 'Searching Odoo…'))
            : focused && term.length < 2 ? l('اكتب حرفين على الأقل.', 'Enter at least two characters.') : ''}
      </p>
    </div>
  );
}
