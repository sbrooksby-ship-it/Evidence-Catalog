import { detectVarieties, type NutritionFacts } from "./conventional-food";
import type { ProductCategory } from "./product-registry";
import type { LabelNutrient } from "./supplement-nutrients";

export type ClaimType = "Nutrient Content Claim" | "Structure/Function Claim" | "Whole-Food / Process Identity" | "General Wellness / Puffery";
export type ClaimClassification = { claim_type: ClaimType; path: "A" | "C" };
export type ClaimFacts = NutritionFacts | { nutrients: LabelNutrient[] };

const functional = /\b(?:supports?|promotes?|maintains?|aids?|boosts?|helps?\s+(?:with|support|maintain|improve)|regularity|digestion|digestive|immune|immunity|energy|mental\s+clarity|focus|cardiovascular|heart\s+(?:health|disease|attack)|stroke|diabetes|cancer|joint|gut|sleep|stress|metaboli\w*|blood\s+(?:pressure|sugar)|cholesterol|inflammation|treats?|cures?|prevents?)\b/i;
export const cholesterolFreeClaim = /\b(?:cholesterol[-\s]+free|free\s+of\s+cholesterol|(?:no|zero|0(?:\.0+)?\s*(?:mg|milligrams?))\s+(?:of\s+)?cholesterol)\b/i;
const nutrient = /\b(?:good\s+source|excellent\s+source|high\s+in|rich\s+in|source\s+of|%[\s-]*d(?:aily)?\.?\s*v(?:alue)?\.?|(?:no|zero|0\s*g(?:rams?)?(?:\s+of)?)\s+added\s+sugars?|low[-\s]+(?:calorie|sodium)|fat[-\s]*free|sugar[-\s]*free)\b|%[\s-]*dv\b/i;
const identity = /\b(?:100\s*%\s+real|whole[-\s]+(?:fruit|food)|freeze[-\s]*dried|vacuum[-\s]*cold|phytonutrients?|no\s+added\s+sweeteners?|single[-\s]*ingredient|encapsulat\w*|botanicals?)\b/i;
const nutrientNames = /\b(?:dietary\s+fib(?:er|re)|fib(?:er|re)|vitamin\s+[a-z](?:-?\d+)?|potassium|calcium|iron|magnesium|manganese|folate|protein|selenium|zinc|sodium|sugars?|fat|calories?|antioxidants?)\b/gi;

function supportsNutrient(copy: string, category: ProductCategory | null, facts: ClaimFacts | null): boolean {
  if (!facts || !category) return false;
  const isFood = "dv" in facts;
  if (category === "conventional_food" !== isFood) return false;
  if (isFood) {
    const varieties = detectVarieties(copy, [facts.variety]);
    if (varieties.length > 1 || (varieties.length === 1 && varieties[0] !== facts.variety)) return false;
  }
  const normalized = copy.toLowerCase();
  if (/\b(?:low[-\s]+(?:calorie|sodium)|fat[-\s]*free|sugar[-\s]*free)\b/i.test(copy)) return false;
  const sugar = /\b(?:no|zero|0\s*g(?:rams?)?(?:\s+of)?)\s+added\s+sugars?\b/i.test(copy);
  if (sugar && (!isFood || facts.added_sugars_g !== 0)) return false;
  const withoutKnownQuantities = copy.replace(/\b(?:no|zero|0\s*g(?:rams?)?(?:\s+of)?)\s+added\s+sugars?\b/gi, "")
    .replace(/\b\d+(?:\.\d+)?\s*%\s*(?:d(?:aily)?\.?\s*v(?:alue)?\.?)/gi, "")
    .replace(/\b100\s*%\s+real\b/gi, "");
  if (/\b\d+(?:\.\d+)?\s*(?:%|(?:g(?:rams?)?|mg|mcg)\b)/i.test(withoutKnownQuantities)) return false;
  const dv = isFood ? facts.dv : Object.fromEntries(facts.nutrients.filter((item) => item.percent_dv !== null)
    .map((item) => [item.nutrient_name.toLowerCase().replace(/^fiber$/, "dietary fiber"), item.percent_dv]));
  const withoutSugar = normalized.replace(/\b(?:no|zero|0\s*g(?:rams?)?(?:\s+of)?)\s+added\s+sugars?\b/gi, "").replace(/\bantioxidants?\b/gi, "");
  const names = Array.from(withoutSugar.matchAll(nutrientNames), (match) => match[0].replace(/^fib(?:er|re)$/, "dietary fiber"));
  const threshold = /\b(?:excellent\s+source|high\s+in|rich\s+in)\b/i.test(copy) ? 20
    : /\b(?:good\s+source|source\s+of)\b/i.test(copy) ? 10 : null;
  const statedDv = Array.from(copy.matchAll(/(\d+(?:\.\d+)?)\s*%\s*(?:d(?:aily)?\.?\s*v(?:alue)?\.?)/gi), (match) => Number(match[1]));
  if (statedDv.length && (statedDv.length !== 1 || names.length !== 1 || dv[names[0]] !== statedDv[0])) return false;
  if (!names.length) return sugar && !withoutSugar.trim().match(/\b(?:high|source|rich|excellent|good|antioxidant)\b/i);
  if (threshold === null && !statedDv.length) return false;
  const goodSource = /\bgood\s+source\b/i.test(copy);
  return names.every((name) => typeof dv[name] === "number" && (dv[name] ?? 0) >= (threshold ?? 0)
    && (!goodSource || (dv[name] ?? 0) < 20));
}

export function classifyClaimOption({ claimText, productCategory, storedNutritionFacts, explicitType }: {
  claimText: string;
  productCategory: ProductCategory | null;
  storedNutritionFacts?: ClaimFacts | null;
  explicitType?: ClaimType | null;
}): ClaimClassification {
  const withoutCholesterolFree = claimText.replace(new RegExp(cholesterolFreeClaim.source, "gi"), "");
  const cholesterolEffect = /\b(?:lowers?|reduces?|improves?)\b[^.!?;]{0,50}\b(?:ldl|lipids?)\b/i.test(withoutCholesterolFree);
  const type: ClaimType = functional.test(withoutCholesterolFree) || cholesterolEffect ? "Structure/Function Claim"
    : cholesterolFreeClaim.test(claimText) || nutrient.test(claimText) || (/\bantioxidants?\b/i.test(claimText) && /\bvitamin\s+[a-z]/i.test(claimText)) ? "Nutrient Content Claim"
    : identity.test(claimText) ? "Whole-Food / Process Identity"
    : explicitType ?? "General Wellness / Puffery";
  return { claim_type: type, path: type === "Structure/Function Claim" ? "A"
    : type === "Nutrient Content Claim" ? (productCategory === "conventional_food" && cholesterolFreeClaim.test(claimText) && !nutrient.test(withoutCholesterolFree))
      || supportsNutrient(claimText, productCategory, storedNutritionFacts ?? null) ? "C" : "A" : "C" };
}
