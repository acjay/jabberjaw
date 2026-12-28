/**
 * Notable contemporary people connected to a place, as story subjects: from the "Notable people"
 * section of the place's Wikipedia article, which names each person and usually says how they're
 * connected ("actress who grew up in Metuchen"). That line goes with the person, so the story can
 * say what the connection is without guessing.
 *
 * "Contemporary" means living (Wikipedia's "Living people" category), or died since 2000.
 *
 * `notablePeople` is the entry point. It returns no one when the article has no such section or
 * Wikipedia fails: people are a garnish, never needed for a story.
 */
import type { Candidate } from '../shared/types.ts';
import { replaceMatches, withExamples } from '../src/regex.ts';
import { wikiParse, wikiQuery } from './context.ts';

/** How many people to offer for one place: the ones with the longest articles. */
export const PEOPLE_PER_PLACE = 12;

/** A list section of people connected to a place, by its heading. */
export const PEOPLE_SECTION = withExamples(
  /^(?:notable (?:people|persons|residents|individuals|natives|figures)|famous (?:people|residents)|people)\b/i,
  {
    matches: {
      'Notable people': 'Notable people',
      'Notable residents': 'Notable residents',
      'Famous residents of Metuchen': 'Famous residents',
    },
    rejects: ['Demographics', 'History of the people', 'Education'],
  },
);

/**
 * One person in a list: a bullet line that starts with a link to their article, and whatever follows,
 * which usually says who they are and how they're connected.
 */
export const PERSON_LINE = withExamples(
  /^\*+\s*(?:'{2,3})?\[\[(?<target>[^\]|#]+)(?:\|(?<label>[^\]]+))?\]\](?<rest>.*)$/,
  {
    matches: {
      '* [[Sarah Jessica Parker]] (born 1965), actress who lived here': {
        target: 'Sarah Jessica Parker',
        rest: ' (born 1965), actress who lived here',
      },
      '** [[John Doe (actor)|John Doe]] (1940–2015), actor': {
        target: 'John Doe (actor)',
        label: 'John Doe',
        rest: ' (1940–2015), actor',
      },
    },
    rejects: ['Some prose with [[a link]].', '* Jane Roe (born 1970), a [[politician]]', '{{div col}}'],
  },
);

/** A life's years in a list line, e.g. "(1940–2015)": the second is the year they died. */
export const LIFE_YEARS = withExamples(/\((?:c\.\s*)?(?<born>\d{4})\s*[–—-]\s*(?<died>\d{4})\)/, {
  matches: { 'John Doe (1940–2015), actor': { born: '1940', died: '2015' } },
  rejects: ['Jane Roe (born 1970), writer', 'Founded (1870)'],
});

/** Someone who died before this year isn't contemporary. */
const CONTEMPORARY_SINCE = 2000;

/** A person named in a place's list, with the list's line about them. */
export type ListedPerson = { title: string; name: string; connection: string; died?: number };

/** Reads the people a list section names, with what it says about each. */
export function parsePeopleList(wikitext: string): ListedPerson[] {
  const people: ListedPerson[] = [];
  for (const line of wikitext.split('\n')) {
    const found = line.match(PERSON_LINE)?.groups;
    if (!found?.target) continue;

    const title = found.target.trim();

    // Lists link to more than people at the start of a line now and then; files and categories aren't people.
    if (/^(?:file|image|category):/i.test(title)) continue;

    const name = plainText(found.label ?? title);
    const connection = plainText(`${found.label ?? title}${found.rest ?? ''}`);
    const died = connection.match(LIFE_YEARS)?.groups?.died;
    people.push({ title, name, connection, died: died ? Number(died) : undefined });
  }

  return people;
}

/** Wikitext as plain text: references, templates, links and formatting removed. */
export function plainText(wikitext: string): string {
  let text = wikitext
    .replace(/<ref[^>]*\/>/g, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, '')
    .replace(/<[^>]+>/g, '');

  // Templates nest, so remove the innermost until none are left.
  let before: string;
  do {
    before = text;
    text = text.replace(/\{\{[^{}]*\}\}/g, '');
  } while (text !== before);

  text = replaceMatches(text, /\[\[(?:[^\]|]*\|)?(?<shown>[^\]]*)\]\]/g, ({ shown }) => shown ?? '');
  return text
    .replace(/'{2,}/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
}

const cache = new Map<string, Candidate[]>();

/**
 * The notable contemporary people connected to a place, as candidates, from its Wikipedia article:
 * the first of `titles` that exists. `placeName` is how the place is named in stories.
 */
export async function notablePeople(titles: string[], placeName: string): Promise<Candidate[]> {
  const key = titles.join('|');
  const cached = cache.get(key);
  if (cached) return cached;

  let people: Candidate[] = [];
  for (const title of titles) {
    const listed = await listedPeople(title);
    if (!listed) continue;

    people = await contemporaries(listed, placeName);
    break;
  }

  cache.set(key, people);
  return people;
}

/** The people a place's article lists, or undefined when there's no such article. */
async function listedPeople(title: string): Promise<ListedPerson[] | undefined> {
  // The article's sections (https://www.mediawiki.org/wiki/API:Parsing_wikitext), to find its
  // list of people. A missing article is an error.
  const sections = await wikiParse({ page: title, prop: 'sections', redirects: '1' });
  if (!sections) return undefined;

  // A "Notable people" section beats a plain "People" one, which is sometimes about demographics.
  const matching = (sections.sections as { line: string; index: string }[])
    .map((candidate) => ({ ...candidate, heading: plainText(candidate.line) }))
    .filter((candidate) => PEOPLE_SECTION.test(candidate.heading));
  const section = matching.find((candidate) => /^(?:notable|famous)/i.test(candidate.heading)) ?? matching[0];
  if (!section) return [];

  // That section's wikitext.
  const text = await wikiParse({ page: title, prop: 'wikitext', section: section.index, redirects: '1' });
  const wikitext: string = text?.wikitext ?? '';
  const listed = parsePeopleList(wikitext);

  // A short section often points to a separate list ("{{Main|List of people from Metuchen}}").
  const main = wikitext.match(/\{\{\s*(?:main|see also)\s*\|\s*(?<list>List of [^|}]+)/i)?.groups?.list;
  if (listed.length < 5 && main) {
    const list = await wikiParse({ page: main.trim(), prop: 'wikitext', redirects: '1' });
    if (list?.wikitext) return [...listed, ...parsePeopleList(list.wikitext)];
  }

  return listed;
}

/** Those of the listed people who are contemporary, best known first, as candidates. */
async function contemporaries(listed: ListedPerson[], placeName: string): Promise<Candidate[]> {
  const recent = listed.filter((person) => !person.died || person.died >= CONTEMPORARY_SINCE);
  const byTitle = new Map(recent.map((person) => [person.title, person]));
  const pages: any[] = [];

  // Each person's article, 50 at a time (https://www.mediawiki.org/wiki/API:Query): whether they're
  // in "Living people", their short description, and their article's size, to tell the best known.
  for (let start = 0; start < recent.length && start < 200; start += 50) {
    const titles = recent.slice(start, start + 50).map((person) => person.title);
    const data = await wikiQuery({
      titles: titles.join('|'),
      redirects: '1',
      prop: 'categories|description|info|pageprops',
      clcategories: 'Category:Living people',
      cllimit: 'max',
      ppprop: 'disambiguation',
    });

    // Follow normalized and redirected titles back to the names the list used.
    for (const step of [...(data?.query?.normalized ?? []), ...(data?.query?.redirects ?? [])]) {
      const person = byTitle.get(step.from);
      if (person) byTitle.set(step.to, person);
    }

    pages.push(...(data?.query?.pages ?? []));
  }

  return pages
    .filter((page) => !page.missing && !(page.pageprops && 'disambiguation' in page.pageprops))
    .filter((page) => (page.categories?.length ?? 0) > 0 || byTitle.get(page.title)?.died)
    .flatMap((page) => {
      const person = byTitle.get(page.title);
      if (!person) return [];

      return [
        {
          id: `person:${page.pageid}`,
          kind: 'person' as const,
          name: person.name,
          description: page.description,
          articleBytes: page.length,
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replaceAll(' ', '_'))}`,
          wikiTitles: [page.title],
          connection: person.connection,
          connectedTo: placeName,
        },
      ];
    })
    .sort((first, second) => (second.articleBytes ?? 0) - (first.articleBytes ?? 0))
    .slice(0, PEOPLE_PER_PLACE);
}
