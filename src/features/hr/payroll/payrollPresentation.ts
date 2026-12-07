export function payrollMoney(
  value: number | null | undefined,
  lang: "ar" | "en",
) {
  return value === null || value === undefined
    ? "—"
    : new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-GB", {
        style: "currency",
        currency: "EGP",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value);
}
export function payrollMonth(period: string, lang: "ar" | "en") {
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "Africa/Cairo",
  }).format(new Date(period + "-01T12:00:00Z"));
}
