import countries from "i18n-iso-countries";
import en from "i18n-iso-countries/langs/en.json";

countries.registerLocale(en);

/** "ARE" -> "United Arab Emirates". A code that isn't a country (e.g. a specimen's UTO) stays as it is. */
export const countryName = (code: string) => countries.getName(code, "en") ?? code;
