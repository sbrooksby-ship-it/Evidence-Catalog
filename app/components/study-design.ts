export function isHumanTrial(design: string, human: boolean): boolean {
  return human && /\b(?:trial|rct|intervention)\b/i.test(design)
    && !/\b(?:review|meta[-\s]?analysis|no\s+(?:clinical\s+|human\s+)?trials?|not\s+(?:a\s+)?(?:clinical\s+)?trial)\b/i.test(design);
}

export function isHumanRct(design: string, human: boolean): boolean {
  return isHumanTrial(design, human)
    && (/\brct\b/i.test(design) || (/\brandomi[sz]ed\b/i.test(design) && /\bcontrolled\b/i.test(design)))
    && !/\b(?:non[-\s]?randomi[sz]ed|not\s+randomi[sz]ed|non[-\s]?controlled|uncontrolled)\b/i.test(design);
}
