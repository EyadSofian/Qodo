import { KPI_TEMPLATES as workbookTemplates } from '../shared/kpi.js';
import { ACCOUNTING_KPI_TEMPLATES } from '../shared/accountingKpiCatalogue.js';

const builtInTemplates = [...workbookTemplates, ...ACCOUNTING_KPI_TEMPLATES.map((template) => ({ ...template, retired: true }))];

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const positive = (value) => Number.isFinite(value) && value > 0;

function distinctIds(items) {
  return items.every((item) => text(item?.id)) && new Set(items.map(({ id }) => id)).size === items.length;
}

function validTemplate(template) {
  if (!template || !['id', 'department', 'ar', 'en', 'descAr', 'descEn', 'sourceFile'].every((key) => text(template[key]))) return false;
  if (!['manager', 'employee'].includes(template.audience) || template.checklistMode !== 'none') return false;
  if (template.scoringMode !== undefined && template.scoringMode !== 'accounting_workbook') return false;
  const { groups } = template;
  if (template.scoringMode === 'accounting_workbook' && (template.department !== 'finance' || groups?.length !== 1)) return false;
  if (!Array.isArray(groups) || !groups.length || !distinctIds(groups)) return false;
  for (const group of groups) {
    if (!text(group.ar) || !text(group.en) || !positive(group.weight) || group.minimumRatio !== null || group.incentiveBands !== null) return false;
    if (!Array.isArray(group.checklist) || group.checklist.length || !Array.isArray(group.kpis) || !group.kpis.length) return false;
    for (const kpi of group.kpis) {
      if (!text(kpi?.ar) || !positive(kpi.weight) || !['higher', 'lower'].includes(kpi.direction)) return false;
      if (kpi.target !== null && !Number.isFinite(kpi.target)) return false;
      if (template.scoringMode === 'accounting_workbook' && (kpi.direction !== 'higher' || !positive(kpi.target) || kpi.inputScale !== 1)) return false;
      if (kpi.inputScale !== undefined && ![1, 100].includes(kpi.inputScale)) return false;
      if (kpi.bands !== null) return false;
    }
  }
  return distinctIds(groups.flatMap(({ kpis }) => kpis))
    && Math.abs(groups.reduce((sum, group) => sum + group.weight, 0) - 100) < 1e-6;
}

function loadCatalogue(raw) {
  if (!raw?.trim()) return builtInTemplates;
  const invalid = () => new Error('KPI_EXTRA_TEMPLATES_JSON must contain valid scorecard templates with distinct IDs.');
  let additional;
  try {
    additional = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(additional) || !additional.every(validTemplate)) throw invalid();
  const templates = [...builtInTemplates, ...additional];
  if (!distinctIds(templates)) throw invalid();
  return templates;
}

export const KPI_TEMPLATES = loadCatalogue(process.env.KPI_EXTRA_TEMPLATES_JSON);

export function kpiTemplateById(id) {
  return KPI_TEMPLATES.find((template) => template.id === String(id)) ?? null;
}
