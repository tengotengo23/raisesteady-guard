// Ranking never changes a channel's screening privileges or age bands.
import { skipRecommendation } from './recommendation-filter.js';
import { jsonAfter, watchFields } from './watch-fields.js';

const explainers = new Set(['@stevemould','@veritasium','@markrober','@tomscottgo']);
const early = new Set([
  '@brickexperimentchannel','@mathantics',
  '@chevostikyou','@artforkidshub','@khanacademykids',
]);
const makers = new Set([
  '@smartereveryday','@theactionlab','@jaredowen','@engineerguyvideo','@brancheducation',
  '@technologyconnections','@essentialcraftsman','@realengineering',
  '@htme','@stuffmadehere','@mymechanics','@gingermason','@the_aesthetic_city',
  '@classicistorg','@robertefuller','@huwrichards','@wintergatan','@aprilwilkerson','@clickspring',
  '@lightleadeddesigns','@3blue1brown','@numberphile','@minutephysics','@paul.sellers',
  '@prostorisyem','@drawsocute','@thoisoi','@charlesdowding1nodig',
]);
export function learningRank(channel, band) {
  const h = (channel.handle || '').toLowerCase();
  if (explainers.has(h)) return 2;
  if (early.has(h)) return older(band) ? 1 : 2;
  return makers.has(h) ? 1 : 0;
}

// Keep the optional selections explicit down to the video and the source. New uploads never inherit a slot.
const selections = new Map([
  ['UCVfwlh9XpX2Y_tQfjeln9QA', new Set(['WylKQKFI_4M','SSBRI49NYmY','185KpeCc-CY'])],
  ['UCDR3wK5N2mihwmRxT3SYCSQ', new Set(['oo4MwEjRssA'])],
]);
export const optional = (c, v) => selections.get(c.id)?.has(v.id) === true;
export const specialist = c => c.handle === '@Bas' || c.topics?.includes('tradition') || selections.has(c.id);
export const older = band => ['9-12','13-15','16-17'].includes(band);
export const storyDay = day => [3,6].includes(new Date(day+'T12:00:00').getDay());

// Apply the format rules to titles and tags. Descriptions often contain sponsor credits
// or exercises described as a "challenge". Check safety terms throughout the description.
const format = /#shorts?\b|\(ad\)|\b(?:shorts|pranks?|giveaways?|unboxing|challenges?|marathon|craziest|scariest|worst fears|all episodes|full episodes?|best episodes|full season|full movie|compilation|best moments|hours? of|trailer|sneak peek|best bits|insane|the dark side|online drawing class|in theaters|announcement|sponsored|advertisement|top \d+|new school year|alcatraz|arcade games|jamming gps|it hurt|cooked steak with lightning)\b|\$\s*\d|марафон|все серии|лучшие серии|сборник|трейлер|челлендж|пранк|ყველა სერია|ნაკრები|კრებული|ტრეილერი/iu;
const skip = /\b(?:cheat(?:er|ing)s?|thieves|steal|scam(?:mer)?s?|death match|first date|blew up|danger(?:ous)?|weapons?|guns?|bombs?|shooting|explosives?|terrifying|murder|elections?|politic(?:s|al)|sermon|saints?|prayer|bible|catechism|gospel|church|jesus|baptism|mass online|crime|violence|stunts?|military|swords?|nukes?|coffins?|funerals?|vicious|attacks?|bloodshed|chainsaws?|axe from|drinkable alcohol|into alcohol|unique brews)\b|криминал|свят(?:ой|ого|ая|ые|ых)|молитв|библи[яи]|христос|წმინდა|ბიბლია|ლოცვა/iu;
const offTopic = /\b(?:etsy|commissions? (?:open|update)|gift guide|streaming now|marker set is here|interim assessments?|shop update|merch(?:andise)?|black friday|discount code|fundraiser|donate|workshop update|capitalism|political|independence day|happy birthday usa|4th of july|fourth of july|controversy|slop|graveyard|explod\w*|falling elevator|fire at gsi|suspicious ingredients|disney\s+hexed|sea devourer|el gran maya|gta\s*\d*|which should you buy|ishowspeed)\b|შავი პარასკევ|ფასდაკლებ|черная пятница|распродаж/iu;
const secondary = /\b(?:AP (?:statistics|calculus|physics)|high school|linear algebra|calculus|virtual particles|quantum|nuclear|radiation|power hammer|solar concentrators|honing guide|saw blades?|thin blades?|blacksmith\w*|axes?|afterma\w*|intense pulsed|fire striker|joint relative frequency|(?:part|episode|ep\.?) (?:[2-9]|\d{2,})|test bench|Johari window)\b/iu;
const middle = /\b(?:middle school|LCM|GCF|prime factorization|powers of 10|arc length|decimals|transformations|algebra|trigonometry|logarithms?)\b/iu;
const spanish = /\b(?:semana \d+|hora del cuento|lectura en voz alta)\b/iu;
const outside = /^(?:SoHills Kids|Cambridge University Press\b|Disney\b|BBC\b|CBC(?:\s+Kids)?\b|GPB(?:\s+Education)?\b|PBS\b|National Geographic\b|Discovery Channel\b|TEDx|TED-Ed\b|izzitEDU|YaleCourses|Be Smart|Insider\b|Common Sense Media|Center for Innovation in Legal Education|D Billions\b|Союзмультфильм|КИНОХАБ|Вовка69|ichi3ruki3|The Ramsey Show\b|Вредный Инвестор|UpFlip\b|6 Months Later|Geography Now\b|Trio Mandili\b)/i;
export const suitable = (v,band,lang='en') => !skipRecommendation(v) && typeof v?.title === 'string' && /\p{L}/u.test(v.title) && !format.test(v.title) &&
  !offTopic.test(v.title) && (lang==='es' || !spanish.test(v.title)) &&
  (!['3-5','6-8','9-12'].includes(band) || !secondary.test(v.title)) &&
  (!['3-5','6-8'].includes(band) || !middle.test(v.title)) &&
  !skip.test(v.title+' '+(v.channel || '')) && !outside.test(v.channel || '');

// A clean title alone is insufficient for a new suggestion. Require a concrete subject on a known channel.
const subject = /\b(?:motion|slowing down|relativity|rpm|tonnes|brakes?|calculus|algebra|quantum|hydraulic\w*|build(?:ing)?|design(?:ed|ing)?|experiment|engine(?:er(?:ing)?)?|robot\w*|physics|light|sound|forces?|magnets?|electric\w*|water|waves?|plants?|garden\w*|wood\w*|bridge\w*|mechan\w*|machines?|drawing|painting|architect\w*|math\w*|geometry|inventions?|explained|science|pumps?|clocks?|works?|repair\w*|restor\w*|structures?|power|optics|aircraft|flight|gravity|glass|materials?|trains?|gears?|motors?|lenses|mirrors?)\b|эксперимент|как работает|рисуем|почему|როგორ|რატომ/iu;

export function checkRelated(meta, id, sources, topics, band, lang) {
  if (!meta || meta.id !== id || !meta.playable || meta.familySafe !== true || meta.live || meta.ageGate ||
      !(meta.lengthSec > 180 && meta.lengthSec <= 2700) || !meta.desc.trim() ||
      !['Education','Science & Technology','Howto & Style'].includes(meta.category)) return null;
  const source = sources.find(c => c.id === meta.channelId);
  if (!source || !learningRank(source) || specialist(source) || source.kind !== 'learn' ||
      !suitable(meta,band,lang) || !topics?.matchPage || !topics.find) return null;
  const keywords = meta.keywords.join(' ');
  if (!subject.test(meta.title+' '+keywords+' '+meta.desc.split(/\n/)[0].slice(0,240)) ||
      format.test(keywords) || /\b(?:gambling|stunts?|pranks?|protests?|war|military|propaganda|horror|crime|murder|evolution|big bang|(?:millions?|billions?) of years|asmr|buy now|ask your parents to buy)\b/iu.test([meta.title,keywords,meta.desc].join(' ')) ||
      topics.matchPage({ host:'www.youtube.com', title:meta.title, description:meta.desc, keywords }).hit ||
      topics.find([meta.title,meta.channel,keywords,meta.desc].join(' ')).length ||
      skip.test(keywords+' '+meta.desc)) return null;
  return { id, title:meta.title.slice(0,200), channel:source.name, channelId:source.id };
}

export async function readPublicVideo(id) {
  if (!/^[\w-]{11}$/.test(id)) return null;
  try {
    const r = await fetch('https://www.youtube.com/watch?v='+id+'&hl=en', {
      credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(4500),
    });
    if (!r.ok || !r.headers.get('content-type')?.includes('text/html')) return null;
    const reader = r.body.getReader(), decoder = new TextDecoder();
    let html = '';
    try {
      while (html.length < 2_000_000) {
        const { value, done } = await reader.read();
        if (done) break;
        html += decoder.decode(value,{stream:true});
        if (html.includes('ytInitialPlayerResponse = ')) {
          const p = jsonAfter(html, 'ytInitialPlayerResponse = ');
          if (p) return watchFields(p);
        }
      }
    } finally { await reader.cancel(); }
  } catch { /* offline, consent page or missing metadata: use the reviewed library */ }
  return null;
}
