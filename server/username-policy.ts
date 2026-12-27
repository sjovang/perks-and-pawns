import { DataSet, RegExpMatcher, englishDataset, englishRecommendedTransformers, parseRawPattern } from 'obscenity';

// Hate symbols and abuse the English dataset does not cover, matched anywhere in a name.
const EXTRA_TERMS = ['hitler', 'nazi', 'siegheil', 'whitepower', 'whitepride', 'killyourself'];
// Terms that stay valid even though they contain a blocked one.
const EXTRA_ALLOWED = ['dickson', 'dickinson', 'penistone', 'shiitake'];
// The matcher folds digits into letters and collapses repeated letters, so these need a plain check.
const LITERAL_TERMS = /1488|kkk/i;
// "kys" is a common abuse but also a fragment of many names, so it only counts as a word of its own.
const WORD_TERMS = /(?:^|[^a-z])kys(?:[^a-z]|$)/i;

const matcher = new RegExpMatcher({
  ...new DataSet<{ originalWord: string }>()
    .addAll(englishDataset)
    .addPhrase(phrase => EXTRA_TERMS.reduce((builder, term) => builder.addPattern(parseRawPattern(term)), phrase.setMetadata({ originalWord: 'extra' })))
    .addPhrase(phrase => EXTRA_ALLOWED.reduce((builder, term) => builder.addWhitelistedTerm(term), phrase))
    .build(),
  ...englishRecommendedTransformers,
});

/**
 * Usernames have no spaces, so a word hidden in one is checked as written, with digits and separators treated as
 * word breaks (`big_ass`, `ass69`, `BigAss`) and with separators removed (`f_u_c_k`). The dataset's own whitelist
 * keeps innocent words such as "Scunthorpe" and "assassin" usable.
 */
export function isUsernameAllowed(username: string): boolean {
  if (LITERAL_TERMS.test(username)) return false;
  const spaced = username.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^A-Za-z]+/g, ' ');
  if (WORD_TERMS.test(spaced)) return false;
  const joined = username.replace(/[_-]+/g, '');
  return ![username, spaced, joined].some(view => matcher.hasMatch(view));
}
