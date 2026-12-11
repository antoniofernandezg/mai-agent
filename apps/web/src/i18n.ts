import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en/mai.json";

/**
 * One namespace, English only. Every user-facing string lives in the resource
 * file; the server never sends prose, only dotted error codes that are looked
 * up here (`mai.errors.<code>`).
 */
void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

export default i18n;
