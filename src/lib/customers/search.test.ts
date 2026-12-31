import { expect, it } from "vitest";
import { parseCustomerQuery } from "@/lib/customers/search";

it.each([
  ["", { by: "newest" }],
  [" %*_ ", { by: "newest" }],
  ["bernard biamungu", { by: "name", words: ["BERNARD", "BIAMUNGU"] }],
  ["Al-Hassan, O'Neil", { by: "name", words: ["AL", "HASSAN", "O", "NEIL"] }],
  ["d5281 7364", { by: "document", prefix: "D52817364" }],
  ["a%,shop_id.eq.x", { by: "name", words: ["A", "SHOP", "ID", "EQ", "X"] }],
])("%j", (typed, query) => expect(parseCustomerQuery(typed)).toEqual(query));
