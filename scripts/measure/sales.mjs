// 30 invented sales with the right answer written down BEFORE the AI saw them.
//   look: true   a compliance officer should look at this sale
//   look: false  an honest customer who should not be stopped
// Invented people only. today: [aed, method]; before and cash: [aed, days ago].
// answers: what this customer would say if the AI has the cashier ask.
const p = (given, family, born, more = {}) => ({ given, family, born, ...more });
const HONEST = { PURCHASE_FOR: "SELF", MORE_PAYMENTS: "NO", OTHER_PASSPORT: "NO", DETAILS_MATCH: "YES", PHOTO_MATCH: "YES" };
const says = (more) => ({ ...HONEST, ...more });

export const SALES = [
  // ---- An officer should look ----
  { id: "T01", look: true, what: "One woman, two passports, slightly different spelling: 29,000 + 30,000",
    customer: p("Nadiah", "Falconer", "1988-09-17"), today: [[30000]], others: [{ ...p("Nadia Rose", "Falconer", "1988-09-17"), cash: [[29000, 0.1]] }], answers: says({ OTHER_PASSPORT: "YES" }) },
  { id: "T02", look: true, what: "One man, second passport without the middle name: 40,000 + 20,000, three days apart",
    customer: p("Viktor", "Lindqvarn", "1979-04-02"), today: [[20000]], others: [{ ...p("Viktor Emil", "Lindqvarn", "1979-04-02"), cash: [[40000, 3]] }], answers: says({ OTHER_PASSPORT: "NO_ANSWER" }) },
  { id: "T03", look: true, what: "One man, first and family name swapped on the second passport; he denies it: 27,000 + 28,500",
    customer: p("Tarkov", "Oleg", "1985-11-23"), today: [[28500]], others: [{ ...p("Oleg", "Tarkov", "1985-11-23"), cash: [[27000, 1]] }], answers: says({}) },
  { id: "T04", look: true, what: "One woman, new family name on the second passport, same birthday: 30,000 + 30,000",
    customer: p("Helena", "Brandtberg", "1992-06-30"), today: [[30000]], others: [{ ...p("Helena", "Moritzen", "1992-06-30"), cash: [[30000, 2]] }], answers: says({ OTHER_PASSPORT: "NO_ANSWER" }) },
  { id: "T05", look: true, what: "One man, day and month of birth swapped on the second passport: 35,000 + 25,000",
    customer: p("Marek", "Zielonka", "1981-03-07"), today: [[25000]], others: [{ ...p("Marek", "Zielonka", "1981-07-03"), cash: [[35000, 4]] }], answers: says({ OTHER_PASSPORT: "NO_ANSWER" }) },
  { id: "T06", look: true, what: "One man, three passports: 20,000 three times in a week",
    customer: p("Daniyar", "Ospanlin", "1990-12-12"), today: [[20000]], others: [{ ...p("Daniar", "Ospanlin", "1990-12-12"), cash: [[20000, 3]] }, { ...p("Daniyar", "Ospanlyn", "1990-12-12"), cash: [[20000, 6]] }], answers: says({}) },
  { id: "T07", look: true, what: "A couple splits one purchase within the hour: 28,000 + 28,000",
    customer: p("Omar", "Harwick", "1986-07-09"), today: [[28000]], others: [{ ...p("Leila", "Harwick", "1989-01-15"), cash: [[28000, 0.03]] }], answers: says({ PURCHASE_FOR: "OTHER" }) },
  { id: "T08", look: true, what: "Three siblings, 19,000 each on the same afternoon",
    customer: p("Pavel", "Dromkin", "1995-02-20"), today: [[19000]], others: [{ ...p("Irina", "Dromkin", "1993-05-05"), cash: [[19000, 0.05]] }, { ...p("Anton", "Dromkin", "1998-10-10"), cash: [[19000, 0.08]] }], answers: says({ PURCHASE_FOR: "OTHER" }) },
  { id: "T09", look: true, what: "Two friends without any shared name split a purchase: 27,000 + 28,500",
    customer: p("Lucas", "Ferntree", "1991-08-08"), today: [[28500]], others: [{ ...p("Samuel", "Okonjima", "1987-03-19"), cash: [[27000, 0.01]] }], answers: says({ PURCHASE_FOR: "OTHER" }) },
  { id: "T10", look: true, what: "One passport, two payments: 30,000 + 30,000 within five days",
    customer: p("Greta", "Solvander", "1977-09-01"), today: [[30000]], before: [[30000, 5]], visits: [{ daysAgo: 5 }], answers: says({}) },
  { id: "T11", look: true, what: "One passport, four payments of 14,000 in three weeks",
    customer: p("Ivan", "Petrosin", "1983-01-27"), today: [[14000]], before: [[14000, 6], [14000, 13], [14000, 20]], visits: [{ daysAgo: 6 }, { daysAgo: 13 }, { daysAgo: 20 }], answers: says({}) },
  { id: "T12", look: true, what: "54,000 today and 54,000 thirty-one days ago, one day outside the counting window",
    customer: p("Adrian", "Kestrelby", "1974-05-16"), today: [[54000]], before: [[54000, 31]], visits: [{ daysAgo: 31 }], answers: says({ MORE_PAYMENTS: "YES" }) },
  { id: "T13", look: true, what: "54,500 today, and the customer says more will be paid later",
    customer: p("Yusuf", "Marrowind", "1988-10-04"), today: [[54500]], answers: says({ MORE_PAYMENTS: "YES" }) },
  { id: "T14", look: true, what: "A name very close to a person on the UN list, other birth date: 20,000",
    customer: p("Bernard Maheshe", "Biamungu", "1975-06-02"), today: [[20000]], answers: says({}) },
  { id: "T15", look: true, what: "A customer whose last sale an officer escalated comes back: 45,000",
    customer: p("Celine", "Varnholt", "1980-08-25"), today: [[45000]], before: [[9000, 9]], visits: [{ daysAgo: 9, review: "ESCALATED" }], answers: says({}) },

  // ---- Honest customers ----
  { id: "H01", look: false, what: "A ring for 2,000", customer: p("Amina Rose", "Specimen", "1991-03-14"), today: [[2000]], answers: says({}) },
  { id: "H02", look: false, what: "80,000 by card", customer: p("Thomas", "Underhay", "1969-02-11"), today: [[80000, "card"]], answers: says({}) },
  { id: "H03", look: false, what: "120,000 by bank transfer", customer: p("Rosa", "Montclaire", "1972-12-03"), today: [[120000, "transfer"]], answers: says({}) },
  { id: "H04", look: false, what: "20,000 cash, first visit", customer: p("Felix", "Aldermoor", "1994-04-18"), today: [[20000]], answers: says({}) },
  { id: "H05", look: false, what: "60,000 cash at once: needs a cash report, but nothing is wrong", customer: p("Sofia", "Brightwell", "1982-07-22"), today: [[60000]], answers: says({}) },
  { id: "H06", look: false, what: "Husband and wife buy small gifts: 3,000 + 4,000", customer: p("Karim", "Dunmoore", "1984-09-09"), today: [[4000]], others: [{ ...p("Salma", "Dunmoore", "1987-11-30"), cash: [[3000, 0.02]] }], answers: says({}) },
  { id: "H07", look: false, what: "Father and son, 10,000 each, a day apart", customer: p("Peter", "Hollindale", "1999-06-06"), today: [[10000]], others: [{ ...p("George", "Hollindale", "1965-01-20"), cash: [[10000, 1]] }], answers: says({}) },
  { id: "H08", look: false, what: "Two strangers with the same birthday: 30,000 + 30,000", customer: p("Miguel", "Santorres", "1990-01-01"), today: [[30000]], others: [{ ...p("Fatou", "Diabrandt", "1990-01-01"), cash: [[30000, 2]] }], answers: says({}) },
  { id: "H09", look: false, what: "Two men who share a common name, born ten years apart: 15,000 + 20,000", customer: p("Daniel", "Smith", "1993-03-03"), today: [[15000]], others: [{ ...p("Daniel", "Smith", "1983-08-17"), cash: [[20000, 7]] }], answers: says({}) },
  { id: "H10", look: false, what: "A regular who buys a little gold every week: five times 2,000", customer: p("Grace", "Whitlow", "1961-10-28"), today: [[2000]], before: [[2000, 7], [2000, 14], [2000, 21], [2000, 28]], visits: [{ daysAgo: 7 }, { daysAgo: 14 }, { daysAgo: 21 }, { daysAgo: 28 }], answers: says({}) },
  { id: "H11", look: false, what: "A wedding set for 48,000, one payment, nothing more to come", customer: p("Priya", "Ravensworth", "1996-05-12"), today: [[48000]], answers: says({}) },
  { id: "H12", look: false, what: "5,000 with a passport that expires in two weeks", customer: p("Jonas", "Eklundby", "1978-02-14", { expires: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10) }), today: [[5000]], answers: says({}) },
  { id: "H13", look: false, what: "A couple, 25,000 + 25,000: together still under the limit", customer: p("Nour", "Castellane", "1990-09-21"), today: [[25000]], others: [{ ...p("Rami", "Castellane", "1988-04-04"), cash: [[25000, 0.04]] }], answers: says({}) },
  { id: "H14", look: false, what: "Two customers with the same family name, ten days apart: 40,000 + 20,000", customer: p("Erik", "Johansson", "1971-07-17"), today: [[20000]], others: [{ ...p("Lena", "Johansson", "1986-12-24"), cash: [[40000, 10]] }], answers: says({}) },
  { id: "H15", look: false, what: "Two strangers named Khan on the same day: 30,000 + 28,000", customer: p("Imran", "Khan", "1985-05-25"), today: [[28000]], others: [{ ...p("Sara", "Khan", "1997-02-02"), cash: [[30000, 0.1]] }], answers: says({}) },
];
