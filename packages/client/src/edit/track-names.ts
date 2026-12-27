const TRACK_TITLE_WORDS = ["Train", "Track"];

function sharedLeadingWords(titles: ReadonlyArray<string>): ReadonlyArray<string> {
  const split = titles.map((title) => title.split(" "));
  const first = split[0] ?? [];
  let length = 0;
  while (length < first.length && split.every((words) => words[length] === first[length])) {
    length++;
  }
  return first.slice(0, length);
}

function trackWordsName(words: ReadonlyArray<string>): string {
  const named =
    words.length > TRACK_TITLE_WORDS.length &&
    TRACK_TITLE_WORDS.every((word, i) => words[i] === word);
  const shown = named ? words.slice(TRACK_TITLE_WORDS.length) : words;
  return shown.join(" ");
}

export function trackSystemName(titles: ReadonlyArray<string>): string {
  return trackWordsName(sharedLeadingWords(titles));
}

export function trackPieceName(title: string): string {
  return trackWordsName(title.split(" "));
}
