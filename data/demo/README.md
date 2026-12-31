# Demo passports

Drawn by a script: invented people, the fictional state "Utopia" (UTO), marked SPECIMEN. Safe to commit.

| File | Expected result |
|---|---|
| `specimen-passport-amina.jpg` | Read · screening CLEAR |
| `specimen-passport-amina-phone.jpg` | Read (tilted, uneven light) |
| `specimen-passport-omar-blurry.jpg` | Refused: "take a new photo" |
| `specimen-passport-bernard.jpg` | Read · POSSIBLE_MATCH → pause, compliance officer reviews |
| `specimen-passport-bernard-phone.jpg` | Same, as a phone photo |
| `specimen-passport-nadia-1.jpg` | Read · CLEAR. Pays AED 29,000 cash: fine on its own |
| `specimen-passport-nadia-2.jpg` | Read · CLEAR. Same birth date, other passport, pays AED 30,000: the code lets it through, the **AI finds the connection** (AED 59,000 together), asks the cashier and holds the sale |

**Bernard Maheshe Biamungu** (born 2 June 1975) is invented. His name is a different spelling of a real
UN-listed person, **BERNARD MAHESHE BYAMUNGU** (UN list, DR Congo sanctions, entry CDi.038, born
10 October 1974). The near-miss is on purpose: it shows the officer a close name with a different
birth date and nationality, the classic false positive a person must clear. With the listed spelling
*and* the listed birth date, Mihak would say MATCH instead.
`src/lib/screening/demo-customers.test.ts` checks both results against the real list snapshot.
