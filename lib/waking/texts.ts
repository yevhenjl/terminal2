const rules = new Intl.PluralRules("ru-RU");
const FORMS: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "памп", few: "пампа" };

/** «1 памп», «3 пампа», «26 пампов». */
export const pumpsText = (n: number): string => `${n} ${FORMS[rules.select(n)] ?? "пампов"}`;
