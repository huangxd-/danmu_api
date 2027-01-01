let cachedRegExp;
let cachedLookbehindSupport = false;

export function supportsLookbehind(RegExpCtor = RegExp) {
  if (RegExpCtor === cachedRegExp) return cachedLookbehindSupport;
  try {
    new RegExpCtor('(?<!a)b');
    cachedLookbehindSupport = true;
  } catch (error) {
    cachedLookbehindSupport = false;
  }
  cachedRegExp = RegExpCtor;
  return cachedLookbehindSupport;
}

export function createCompatRegExp(originalSource, flags, fallbackSource, RegExpCtor = RegExp) {
  try {
    return new RegExpCtor(originalSource, flags);
  } catch (error) {
    if (!supportsLookbehind(RegExpCtor)) return new RegExpCtor(fallbackSource, flags);
    throw error;
  }
}
