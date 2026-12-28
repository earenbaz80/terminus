import { describe, expect, it } from 'vitest';
import { decodeHtmlEntities } from './htmlEntities';

describe('decodeHtmlEntities', () => {
  it('decodifica entidades con nombre, también en minúsculas', () => {
    expect(decodeHtmlEntities('A &amp; B &lsquo;hola&rsquo; &mdash; &Ntilde; &ntilde;')).toBe(
      'A & B ‘hola’ — Ñ ñ'
    );
  });

  it('decodifica entidades numéricas decimales y hexadecimales', () => {
    expect(decodeHtmlEntities('&#65;&#x42;&#x43;')).toBe('ABC');
    expect(decodeHtmlEntities('&#161;Hola&#x21;')).toBe('¡Hola!');
  });

  it('deja intacto lo que no es una entidad válida', () => {
    expect(decodeHtmlEntities('&desconocida; &amp;sin-punto')).toBe('&desconocida; &sin-punto');
    expect(decodeHtmlEntities('&#0;&#x110000;&#xzz;')).toBe('&#0;&#x110000;&#xzz;');
  });
});
