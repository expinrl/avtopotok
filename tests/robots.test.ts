import { describe, expect, it } from 'vitest';
import { isPathAllowed, parseRobots } from '../server/parsers/robots';

const SAMPLE = `
User-agent: AhrefsBot
Disallow: /

User-Agent: Googlebot
Disallow: *=&*
Disallow: *pageNumber=*

User-agent: *
Disallow: /private/
Disallow: *?page=
Allow: /public/
Disallow: /*?

User-agent: MyBot
Disallow: /
Crawl-delay: 5
`;

describe('parseRobots', () => {
  it('выбирает правила для конкретного бота', () => {
    const { rules, crawlDelay } = parseRobots(SAMPLE, 'MyBot/1.0');
    expect(crawlDelay).toBe(5);
    expect(isPathAllowed(rules, '/anything')).toBe(false);
  });

  it('использует правила * для остальных', () => {
    const { rules } = parseRobots(SAMPLE, 'AvtoPotokBot/0.1');
    expect(isPathAllowed(rules, '/auto/')).toBe(true);
    expect(isPathAllowed(rules, '/private/page')).toBe(false);
    expect(isPathAllowed(rules, '/catalog?page=2')).toBe(false);
    expect(isPathAllowed(rules, '/public/item')).toBe(true);
  });

  it('учитывает приоритет Allow над более коротким Disallow', () => {
    const { rules } = parseRobots('User-agent: *\nDisallow: /\nAllow: /auto/\n', 'Bot/1');
    expect(isPathAllowed(rules, '/auto/toyota/')).toBe(true);
    expect(isPathAllowed(rules, '/other')).toBe(false);
  });

  it('понимает шаблоны с * и $', () => {
    const { rules } = parseRobots(SAMPLE, 'Googlebot');
    expect(isPathAllowed(rules, '/auto/?minyear=&maxprice=2')).toBe(false);
    expect(isPathAllowed(rules, '/auto/?minyear=2015&maxprice=2')).toBe(true);
    expect(isPathAllowed(rules, '/auto/?pageNumber=3')).toBe(false);
    expect(isPathAllowed(rules, '/auto/toyota/')).toBe(true);
  });

  it('запрещает любые URL с параметрами, если указано Disallow: /*?', () => {
    const { rules } = parseRobots(SAMPLE, 'AvtoPotokBot/0.1');
    expect(isPathAllowed(rules, '/catalog/?')).toBe(false);
    expect(isPathAllowed(rules, '/catalog?page=2')).toBe(false);
    expect(isPathAllowed(rules, '/catalog/')).toBe(true);
  });
});
