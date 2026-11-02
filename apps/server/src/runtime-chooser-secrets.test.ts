import { expect, test } from 'vitest';
import { containsSecret, hostChooserPresentation } from './runtime-presentation-service';

test.each(['sales\\archive', 'sales"archive'])(
  'runtime chooser refuses raw escaped credential %s in listings and approval',
  (secret) => {
    const path = '/allowed/' + secret + '/file.txt';
    const selected = { selected: path };
    // Reproduces the reviewed bypass: the JSON wire spelling is not the displayed string.
    expect(containsSecret(Buffer.from(JSON.stringify(selected)), [secret])).toBe(false);
    expect(() => hostChooserPresentation(selected, [secret])).toThrow('実行資料');
    const listing = {
      directory: '/allowed',
      filter: -1,
      filters: ['txt'],
      entries: [{ name: secret + '.txt', path, directory: false, token: 'proof' }],
    };
    expect(() => hostChooserPresentation(listing, [secret])).toThrow('実行資料');
    expect(() =>
      hostChooserPresentation({ ...listing, entries: [], directory: '/allowed/' + secret }, [
        secret,
      ]),
    ).toThrow('実行資料');
    expect(() =>
      hostChooserPresentation({ ...listing, entries: [], parent: '/allowed/' + secret }, [secret]),
    ).toThrow('実行資料');
    expect(() =>
      hostChooserPresentation({ ...listing, entries: [], filters: [secret] }, [secret]),
    ).toThrow('実行資料');
    expect(
      hostChooserPresentation({ ...listing, entries: [], directory: '/allowed/safe' }, [secret]),
    ).toMatchObject({ directory: '/allowed/safe' });
  },
);
