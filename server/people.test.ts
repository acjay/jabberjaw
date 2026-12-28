import { describe, expect, it } from 'vitest';
import { parsePeopleList, plainText } from './people.ts';

describe('parsePeopleList', () => {
  const section = [
    'Notable people who were born in, residents of, or otherwise closely associated with the borough include:',
    '{{div col|colwidth=30em}}',
    '* [[Jane Roe]] (born 1970), [[novelist]] who grew up in Metuchen.<ref>{{cite web|title=Roe|url=x}}</ref>',
    '* [[John Doe (actor)|John Doe]] (1940–2015), actor and longtime resident.<ref name="doe" />',
    '* Someone Unlinked (born 1980), a [[politician]]',
    '* [[File:Metuchen.jpg|thumb]]',
    '{{div col end}}',
  ].join('\n');

  it('reads each linked person, with the list line as the connection', () => {
    expect(parsePeopleList(section)).toEqual([
      {
        title: 'Jane Roe',
        name: 'Jane Roe',
        connection: 'Jane Roe (born 1970), novelist who grew up in Metuchen.',
        died: undefined,
      },
      {
        title: 'John Doe (actor)',
        name: 'John Doe',
        connection: 'John Doe (1940–2015), actor and longtime resident.',
        died: 2015,
      },
    ]);
  });
});

describe('plainText', () => {
  it('drops references, nested templates and link targets', () => {
    expect(plainText("''[[Star Wars (film)|Star Wars]]'' star{{efn|text {{nested}}}} <ref>x</ref>, here")).toBe(
      'Star Wars star, here',
    );
  });
});
