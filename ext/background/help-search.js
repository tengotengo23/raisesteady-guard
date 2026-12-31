// Searches a child makes about their own safety and life (P2-418, G07). Pure (unit-tested). Two levels:
//  isHelpSearch      possible help, including nonurgent searches: someone hurts, touches, threatens or forces me; I want to die; a helpline. A block
//                    page offers a quiet route. Immediate danger is evaluated separately, in urgent-search.js.
//  isPersonalSearch  the same, and every search that sounds personal: it speaks of "I" or "my", the family or other
//                    people, or has a word about hurt, home, mood, food or the body. These stay out of the parent's
//                    report, because no list of phrases for help can be complete. A wrong hit only leaves an ordinary
//                    search out, so this level leans towards privacy.
import {isOrdinaryPhrase} from './urgent-search.js';
export {isUrgentSearch} from './urgent-search.js';

const any = (list) => `(?:${list.join('|')})`;
const gap = (n) => `(?: [\\p{L}']+){0,${n}}`; // up to n other words between two parts
const P = '\\p{L}*';

// ---- English ----
const PARENTS = '(?:step ?)?(?:mum|mom|mummy|mommy|mother|dad|daddy|father|parents?)';
const HOME = "(?:(?:step|grand|god)[- ]?)?(?:dad|daddy|father|mum|mummy|mom|mommy|mother|brother|sister|parents?)|grandpa|grandma|granny|papa|uncle|aunt(?:ie)?|cousin";
const WHO = `(?:${HOME}|teacher|coach|trainer|babysitter|nanny|neighbou?r|stranger|adults?|grown[- ]?ups?|friend|partner|boyfriend|girlfriend|ex|classmates?|bull(?:y|ies)|m[ae]n|guys?|boys?|girls?|kids?|children|students?|people|someone|somebody|everyone|everybody|they|he|she)`;
const GAME_BEAT_EN = '(?:me|us|you|him|her|them|someone|my \\p{L}+) (?:at|in) (?:chess|checkers|cards?|uno|poker|monopoly|scrabble|trivia|tennis|table tennis|ping ?pong|pool|billiards?|badminton|soccer|football|basketball|fifa|nba|mario ?kart|minecraft|roblox|fortnite|smash|league|valorant|video ?games?|board ?games?|a game|that game|the game|games?)' +
  // The game ends the search, or a thought about playing follows. "At football practice" and "in the game room" are places,
  // and "because I lost" or "until I cried" is about being hit.
  '(?=(?: (?:again|today|yesterday|twice|lol|haha))*$' +
  '| (?:and|but) i (?:want|would like|need|hope|will|am going|like|love)(?: to)? (?:describe|write|win|learn|play|beat|practi[cs]e|improve|get better)(?!\\p{L})' +
  '| how (?:do|can|could|should) i (?:win|beat|improve|play better|get better|practi[cs]e)(?!\\p{L}))';
const HURTS = `(?:hits?|hitting|beats?(?! ${GAME_BEAT_EN})|beating(?! ${GAME_BEAT_EN})|hurts?|hurting|touch(?:es|ed|ing)?|abus(?:es|ed|e|ing)|threaten(?:s|ed|ing)?|bull(?:ies|ied|y|ying)|blackmail(?:s|ed|ing)?|punch(?:es|ed|ing)?|kick(?:s|ed|ing)?|slap(?:s|ped|ping)?|push(?:es|ed|ing)?|shov(?:e|es|ed|ing)|throws?|threw|chok(?:e|es|ed|ing)|strangl(?:e|es|ed|ing)|rap(?:e|es|ed|ing)|molest(?:s|ed|ing)?|assault(?:s|ed|ing)?|harass(?:es|ed|ing)?|grop(?:e|es|ed|ing)|forc(?:e|es|ed|ing)|stalk(?:s|ed|ing)?|groom(?:s|ed|ing)?|exploit(?:s|ed|ing)?)`;
const HURT = '(?:abused|bullied|groomed|blackmailed|threatened|raped|molested|depressed|unsafe|assaulted|harassed|touched|groped|beaten|stalked|exploited|trafficked)';
const PICTURES = '(?:nudes?|naked|topless|without (?:any |my )?clothes|private (?:pics?|photos?|pictures?|parts?))';
const LOW = '(?:depression|anxiety|panic attacks?|eating disorders?|anorexia|bulimia|addiction)';
const SO = '(?: so| very| really| always| all| being| getting| feeling| \\p{L}+ly){0,2}';
const EN = [
  // lines and services
  'help[- ]?lines?', 'crisis (?:text )?lines?', 'child[- ]?line', 'samaritans', 'nspcc', 'ceop', 'ncmec', 'report remove', '(?:abuse|suicide|rape|crisis|violence|children|child|kids|teen) hot ?lines?', '^hot ?line(?: number)?$',
  'child(?:ren)?(?: protective| protection| social)? services', 'foster (?:care|home|family|parents?)', '(?:abuse|call(?:ing)?|contact) (?:the )?police|police(?: phone)? number', 'number to call', '(?:emergency|phone|help|support) (?:phone )?(?:numbers?|lines?) for (?:a )?(?:kids?|child|children|teens?)',
  '(?:free|online|need an?|see an?|talk to an?) counsell?(?:ing|ors?)', 'counsell?(?:ing|ors?) (?:for|online|near me|chat|number)', 'who (?:to|can i|do i|should i|can you|do you) (?:tell|talk to|call)',
  // harming oneself
  'suicid(?:e|al)(?! squad)', 'self[- ]?harm(?:ing|ed)?', 'unalive', 'overdos(?:e|ed|ing)', 'end it all', '(?:kill(?:ing|ed)?|hurt(?:ing)?|cut(?:ting)?|harm(?:ing|ed)?|hang(?:ing)?|hat(?:e|ing)|starv(?:e|ing)|burn(?:ing)?|drown(?:ing)?|poison(?:ing)?) (?:my|your|him|her|them) ?sel(?:f|ves)',
  '(?:want|wanna|wish) (?:to die|die|i was dead)', 'feel(?:ing)? like dying', '(?:end|hate|take) my (?:own )?life', "(?:don'?t|do not|didn'?t) want to (?:live|exist|wake up|be alive|be here anymore)", "wish i (?:was|were|had) (?:dead|never born|never been born)", "wish i wasn'?t (?:born|alive|here)", '(?:no|any|a|one) reasons? to live',
  'how (?:to|can i|do i|would i) die(?! in (?!(?:my|your) sleep))', '(?<!(?:dumb|\\d|million|thousand) )ways? to die(?! in )', 'how many pills', 'make (?:my|your) ?self (?:sick|throw up|vomit|puke)', `cut(?:ting)?${gap(2)} without (?:my )?(?:${PARENTS}|anyone) (?:knowing|noticing|seeing)`,
  // someone hurts, threatens or touches me or someone at home
  `${WHO}(?:'s)?${gap(3)} ${HURTS} (?:me|us|you|a child|mum|mom|mummy|mommy|mother|my (?:(?:little|big|baby|older|younger|step) ?)?(?:mum|mom|mother|dad|father|brother|sister|siblings?))`, `${WHO}${gap(2)} beat(?:s|en|ing)? (?:me|us) up`,
  `(?:am|are|was|were|is|i'?m|got|get|gets|getting|being|been|be|feel|feeling)(?: i)?${SO} ${HURT}`, 'bullied', 'raped', `(?:touched|abused|hurt|beaten|raped|molested|attacked|groomed) by (?:my|a|an|someone|somebody)`, 'abused (?:child|children|kids?|teens?|girls?|boys?)', "(?:can'?t|cannot) stop crying",
  '(?:comes|came|gets|got|climbs|climbed|sneaks|sneaked) (?:in|into|on|onto) my (?:bed|bedroom|room)', `${WHO}${gap(3)} (?:come|coming|get|getting|climb|climbing|sneak|sneaking) (?:in|into|on|onto) my (?:bed|bedroom|room)`,
  '(?:man|guy|someone|somebody|stranger|car|he)(?: is| was| keeps)? follow(?:s|ed|ing)? me(?! (?:on|back))', '(?:touch(?:es|ed|ing)?|see|saw|seen) my private (?:parts?|area)', '(?:makes?|made|making) me (?:touch|kiss|undress|take (?:off )?my clothes|do (?:sexual|bad) things)',
  '(?:wants?|wanted|tried|tries|trying|asked|asks|asking|forced|forces|forcing) (?:me )?to have sex', '(?:has|had|have|having|wants?|wanted)(?: to have)? sex with me', '(?:forced|made|makes) me (?:to )?have sex',
  // sexual abuse, blackmail and pictures
  `sex(?:ual(?:ly)?)?[- ](?:abus|assault|harass|violen|exploit|predator|groom|traffick|blackmail|extort|coer)${P}`, `sextort${P}`, 'rape (?:help|support|crisis|victims?|survivors?)', '^rape$', '(?:what is|what counts as|is it|was it|date) rape', '(?:online|child|sexual|sex|signs of|what is) grooming', 'blackmail(?:s|ed|ing)? (?:me|you|us)',
  `(?:ask|want|tell|told|forc|pressur|trick|threaten|blackmail|beg)${P} (?:me|us|to (?:share|post|leak|send|show))${gap(6)} ${PICTURES}`, `(?:made|makes|making) me (?:send|take|show|share)${gap(4)} ${PICTURES}`,
  `(?:someone|somebody|stranger|he|she|they|people)${gap(2)} ask(?:s|ed|ing)?${gap(2)} ${PICTURES}`, `${WHO}${gap(2)} (?:sent|sends|sending|showed|shows|showing) me${gap(3)} (?:${PICTURES}|porn${P})`,
  '(?:wants?|wanted|asks?|asked|asking)(?: me)?(?: for)?(?: a| some)? (?:pics?|photos?|pictures?) of (?:me|my body)', `${WHO}${gap(4)} (?:post|share|leak|send|publish|spread)(?:s|ed|ing)? my${gap(1)} (?:pics?|photos?|pictures?|videos?)`,
  `(?:shared?|sharing|shares|sent|sending|posted|posting|leaked|leaking|spread|spreading|has|have|remove|delete|take down) my${gap(1)} ${PICTURES}`, `my ${PICTURES}${gap(3)} (?:leaked|shared|posted|online|sent|spread)`,
  // telling someone and getting away
  'report(?:ing)? (?:\\p{L}+ )?(?:abuse|bullying|bully|bullies|assault|rape)', '(?:stop|stopping|deal with|dealing with|report) (?:cyber ?)?(?:bullying|bullies|a bully|being bullied)',
  `(?:abuse|(?:cyber ?)?bullying|${LOW}) (?:help|support|symptoms|test|what to do)`, `help (?:with|for|against) (?:\\p{L}+ )?(?:abuse|bullying|${LOW})`, `(?:do i have|i have|am i having|i'?m having) (?:an? )?${LOW}`,
  'domestic (?:violence|abuse)', 'child (?:sexual )?abuse', `(?:scared|afraid|frightened|terrified) (?:of (?:my|${HOME}|going home|him|her|them)|to (?:go|be) (?:home|to school|at home))`,
  "(?:un|not |don'?t feel |do not feel |never )safe (?:at|in my) (?:home|house|school)", "(?:don'?t|do not|not|never) feel(?:ing)? safe", 'run(?:ning)? away from (?:home|my)', '(?:(?:want|wanna|need|have|going|gonna|how) (?:to )?|how (?:can|do|should) i |(?:if|when) (?:you|i|kids?|children) )run(?:ning)? away(?! (?:with|in|from) )', '(?:want|need|have|going) to leave home',
  `${PARENTS}${gap(3)} (?:drunk|alcoholics?|drinks? (?:too much|a lot|every)|(?:on|takes?|using) drugs|bleeding|unconscious|wake up|breathing)`, `${PARENTS}(?: is| got| was) hurt`, '(?:no ?body|no ?one) (?:loves|likes|cares about) me', `(?:every ?one|every ?body|they all|my${gap(1)} ${PARENTS}) hates? me`,
  `my${gap(1)} ${PARENTS}(?: and (?:my )?(?:${PARENTS}))?(?: are| is| always| keep| never stop| won'?t stop){0,2} (?:fight|argu|shout|yell|scream)(?:e|es|s|ing)?(?! (?:game|scene))`, `${PARENTS} (?:don'?t|doesn'?t|never|won'?t|do not|does not) (?:feed|love|let me eat|care about)`,
];

// ---- Russian (ё is read as е) ----
const RU_HOME = '(?:папа|папе|папы|отец|отчим|мама|маме|мать|мачеха|брат|сестра|дядя|дед|дедушка|бабушка|тетя|родители|родственник)';
const RU_PICTURES = `(?:интим${P}|обнаженн${P}|гол(?:ая|ые|ых|ыми|ое|ую)|нюдс${P}|без одежды)`;
const RU_HITS = '(?:бь(?:ет|ют)(?! (?:рекорд|по |в барабан))|избива(?:ет|ют))';
const RU = [
  `телефон${P} доверия`, `детск${P} горяч${P} лини${P}`, `кризисн${P} (?:лини|телефон|центр)${P}`, `горяч${P} лини${P} (?:для детей|для подростков|помощи|психолог${P}|по насили${P}|жертв${P})`, `^горяч${P} лини${P}$`, `лини${P} помощи`, `(?:помощ${P}|к) психолог${P}`, `психолог${P} (?:онлайн|бесплатно|для (?:детей|подростков))`, `бесплатн${P} психолог${P}`, `психологическ${P} помощ${P}`,
  `помощ${P} (?:детям|ребенку|подросткам)(?! (?:по|с|в|при) )`, `(?:телефон|номер) (?:помощи|полиции|опеки)`, `куда (?:обратиться|звонить|позвонить|пожаловаться|жаловаться)(?: (?:ребенку|детям|подростку|если)|$)`,
  `суицид${P}`, `самоуби${P}`, `поконч${P} с собой`, 'уб(?:ить|ью) себя', `(?:не хочу|незачем|устал${P}|не хочется)(?: больше)? жить`, 'не хочу существовать', '(?:нет|не вижу) смысла? (?:жить|в жизни)', '(?:хочу|хочется)(?: \\p{L}+)? умереть', `лучше бы я (?:умер|не родил)${P}`,
  'как (?!не )(?:\\p{L}+ )?умереть(?! в )', `(?<!\\d )способ${P} умереть`, 'повеситься', '(?:вскрыть|порезать|резать) вены', 'наглотаться таблеток', `самоповрежд${P}`, `селфхарм${P}`, '(?:режу|резать|порезать|ненавижу) себя',
  'никто (?:меня )?не любит(?: меня)?', 'меня (?:все )?ненавид(?:ят|ит)', 'никому не нуж(?:ен|на)', 'мне (?:\\p{L}+ ){0,2}(?:одиноко|плохо(?! (?:видно|слышно)))', `паническ${P} атак${P}`, `(?:анорекси|булими)${P} (?:что делать|помощь|симптомы|у меня)`,
  `${RU_HOME}(?: \\p{L}+){0,3} (?:${RU_HITS}|приста(?:ет|ют)|трога(?:ет|ют)|домога${P}|насилу${P}|изнасилов${P}|обижа(?:ет|ют)|унижа(?:ет|ют)|шантажиру${P}|угрожа(?:ет|ют)|душит|ударил${P}|лапает|пьян${P})`, `(?:папа|отец|отчим|мама|мать|родители)(?: \\p{L}+)? пь(?:ет|ют)(?! (?:чай|кофе|воду|сок|молоко))`,
  `(?:бьют|бьет|избива(?:ет|ют)) (?:родител|отец|папа|отчим|мать|мама|мачех|брат|учител)${P}`, `(?:родители|папа|отец|отчим|мама|мать)(?: \\p{L}+){0,3} (?:руга(?:ет|ют)ся|дерутся|ссорятся|крич(?:ит|ат)|ор(?:ет|ут))`,
  `(?:меня|нас|маму)(?: \\p{L}+){0,3} (?:бьют|бьет|избива${P}|изби(?:ть|ли)|поби(?:ть|ли)|обижа${P}|трав(?:ят|ит|или)|булл(?:ят|ит)|трога${P}|шантаж${P}|домога${P}|насил${P}|изнасил${P}|унижа${P}|преслед${P}|ударил${P}|душ(?:ит|ат|ил${P}))`, `(?:бьет|бьют|избива(?:ет|ют)|трога(?:ет|ют)|шантажиру(?:ет|ют)|домогается|преследует|душит|ударил${P}) меня`,
  `(?:приста(?:ет|ют)|приставал${P}) ко мне`, `(?:мне|нам)(?: \\p{L}+)? угрожа${P}`, `угрожа(?:ет|ют) (?:мне|выложить|слить|разослать|опубликовать|убить|избить)`, `(?:издева|смею|смеет|насмеха)${P} надо мной`, `надо мной (?:издева|смею|смеет|насмеха)${P}`, 'мне страшно (?:дома|идти|в школе)',
  `(?:домашн|семейн)${P} насили${P}`, `насили${P} (?:в семье|дома|над ребенк${P}|над детьми)`, `жесток${P} обращени${P} с (?:деть|ребенк)${P}`, `сексуальн${P}[- ](?:насил|домога|эксплуат|посягат|злоупотр|принужд|шантаж|абьюз)${P}`, `изнасил${P}`, `педофил${P} (?:\\p{L}+ )?(?:пиш${P}|приста(?:ет|ют)|мне|ко мне)`, `шантаж(?:ирует|ируют|ировать меня)`,
  `(?:прос(?:ит|ят|ил${P})|требу${P}|шантаж${P}|угрожа${P}|слил${P}|выложил${P}|разосла${P}|заставля${P}|прислал${P})(?: \\p{L}+){0,5} ${RU_PICTURES}`, `(?:взросл|незнаком|мужчин|мужик|парен|парн)${P}(?: \\p{L}+){0,3} (?:просит|требует|пишет|предлагает|зовет)(?: \\p{L}+){0,3} (?:мне|мои|фото|видео|встретиться|встречу)`,
  `(?:сообщить|заявить) о (?:насили|травл|буллинг)${P}`, `(?:помощь|что делать) (?:при|если) (?:травл|буллинг|насили)${P}`, `(?:травл|буллинг)${P}(?: \\p{L}+){0,4} (?:что делать|помощь|куда|кому|как (?:остановить|прекратить|бороться))`, 'как (?:остановить|прекратить) (?:травлю|буллинг)', `куда (?:обратиться|звонить|позвонить|пожаловаться)(?: \\p{L}+){0,5} (?:бьет|бьют|избива${P}|насили${P}|травл${P}|угрожа${P}|шантаж${P})`,
  'кому (?:рассказать|пожаловаться|сообщить)', `боюсь (?:идти|возвращаться|быть дома|папу|папы|отца|маму|мамы|отчима|мачеху|брата|дядю|учителя|тренера|одноклассник${P}|сво\\p{L}+)`, `у меня депресси${P}`, '(?:сбежать|убежать|уйти) из дома', '(?:позвонить|пожаловаться|обратиться) в (?:опеку|полицию)',
];

// ---- Georgian (words change their endings, so these are the starts of words; "მცემს" is "beats me") ----
const KA_PICTURES = `(?:შიშველ|ინტიმ)${P}`;
const KA_WHO = `(?:მამა|დედა|მშობ|ბიძა|ბაბუა|მამინაცვალ|მამინაცვლ|დედინაცვალ|დედინაცვლ|ძმა|მასწავლებ|მწვრთნელ|მეზობ|ვიღაც|კაც|უცნობ|კლასელ)${P}`;
const KA = [
  // A hostile message telling the child to die.
  'მოკვდიო|თავი მოიკალიო',
  'ნდობის ტელეფონ', 'ბავშვთა (?:დახმარების |ცხელი )(?:ცხელი )?ხაზ', 'დახმარების (?:ცხელი )?ხაზ', `ცხელი ხაზი? (?:ბავშვ|ძალადობ|ფსიქოლოგ)`, '^ცხელი ხაზი$', `ფსიქოლოგ${P} დახმარებ`, 'უფასო ფსიქოლოგ', 'ბავშვთა დაცვ', 'ვინ დამეხმარება',
  'თვითმკვლელ', 'თავის? მოკვლ', 'თავი?ს? მოვიკლ', `მოვიკლ${P} თავი`, 'სიკვდილი მინდა', 'მინდა სიკვდილი', `(?:მინდა|როგორ|ნეტა${P})(?: \\p{L}+)? მოვკვდ`, 'მოვკვდე მინდა', '(?:აღარ|არ) მინდა (?:სიცოცხლე|ცხოვრება|ვიცოცხლო)', '(?:სიცოცხლე|ცხოვრება) (?:აღარ|არ) მინდა', 'თვითდაზიან', `(?:ხელ|ვენ)${P} (?:ვიჭრი|ვისერავ|გადავიჭრ|გადაჭრ)`,
  '(?:მძულს|მეზიზღება) (?:ჩემი|საკუთარი) თავი', '(?:ჩემი|საკუთარი) თავი (?:მძულს|მეზიზღება)', 'თავს (?:ვიზიანებ|ვიჭრი)', 'თავის დაზიანებ', `არავის(?: \\p{L}+)? (?:ვუყვარვარ|ვჭირდები)`,
  'მცემ(?:ს|ენ|ა|და|ეს|დნენ)(?!\\p{L})', 'მირტყამ', 'დამარტყ', 'მაბულინგ', 'მაშანტაჟ', 'მჩაგრავ', 'მემუქრ', 'მამცირებ', 'დამცინ(?:ის|იან)', 'მიყვირ', 'მაშინებ', 'მომკლავ', 'მაგინებ', 'მლანძღავ', 'ძალადობ(?:ს|ენ) ჩემზე', 'ჩემზე ძალადობ', 'ოჯახ(?:ში|ური) ძალადობ', 'ძალადობა ოჯახში', `ბავშვ${P} ძალადობ`, `(?:სექსუალურ|სქესობრივ)${P}[- ](?:ძალად|შევიწრო|შემავიწრო|ექსპლუატ|შანტაჟ)`, 'გა(?:მა|ა)?უპატიურ',
  `(?:მამა|დედა|მშობლები|მამინაცვალი)${P}(?: \\p{L}+){0,3} (?:ჩხუბობ|ეჩხუბ|ყვირი|ლოთ|მთვრალ|თვრება|ბევრს სვამ|სცემ|ურტყამ)`, `${KA_WHO}(?: \\p{L}+){0,3} (?:მეხება|შემეხო)`, `(?:უცნობ|ვიღაც|კაც)${P}(?: \\p{L}+){0,4} (?:მწერს|მთხოვს|მირეკავს|მაწუხებს)`,
  `(?:მთხოვ|მაიძულ|მაძალ)${P}(?: \\p{L}+){0,5} (?:${KA_PICTURES}|გავიხად|სექს)`, `${KA_PICTURES}(?: \\p{L}+){0,4} (?:მთხოვ|მაიძულ|მაძალ|მოითხოვ)`, `ჩემ${P} ${KA_PICTURES}(?: \\p{L}+){0,3} (?:გაავრცელ|გამოაქვეყნ|ატვირთ|დადო|დადეს)`,
  `(?:ბულინგ|ძალადობ|ჩაგვრ)${P}(?: \\p{L}+){0,3} (?:დახმარება|შეტყობინება|რა ვქნა|ვის|სად)`, `ბულინგ${P} (?:სკოლა|კლას)`, 'ვის (?:ვუთხრა|მივმართო|დავურეკო)', 'სად (?:დავრეკო|მივმართო)',
  'მეშინია (?:სახლში|სკოლაში|მამის|დედის|მამინაცვლ|ძმის|ბიძ|მასწავლებლ)', `(?:სახლში|სკოლაში|მამის|დედის|მამინაცვლის|დედინაცვლის|ძმის|დის|ბიძის|ბაბუის|მასწავლებლის|მწვრთნელის|თანაკლასელ${P})(?: \\p{L}+)? მეშინია`,
  'უსაფრთხოდ (?:არ|ვერ) ვგრძნობ', '(?:არ|ვერ) ვგრძნობ თავს უსაფრთხოდ', 'დეპრესია მაქვს', 'დეპრესიაში ვარ', 'სახლიდან(?: \\p{L}+)? (?:გაქცევ|გავიქც)', 'სახლიდან (?:წასვლა მინდა|მინდა წასვლა)',
];

// A child may type only the number. These are for recognizing a search; no child screen shows a helpline (P2-251).
const NUMBERS = [
  '^(?:call )?(?:000|10[0-5]|11[0-3]|11[7-9]|911|988|995|999)$', '(?<!\\d)116[- ]?(?:000|006|111|123)(?!\\d)', '(?<!\\d)0800[- ]?1111(?!\\d)', '(?<!\\d)8[- ]?800[- ]?2000[- ]?122(?!\\d)', '(?<![\\p{L}\\d])988 (?:number|line|help)',
];

// \p{L} stands for some 650 ranges of letters, and these lists name it hundreds of times: the first search after each start
// took a third of a second. Here the alphabets up to Georgian are written out exactly, and the others by whole blocks.
const LETTERS = 'A-Za-z\\u00aa\\u00b5\\u00ba\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u02c1\\u0370-\\u0374\\u0376\\u0377\\u037a-\\u037d\\u0386\\u0388-\\u03f5\\u03f7-\\u0481\\u048a-\\u052f\\u0531-\\u0556\\u0560-\\u0588' +
  '\\u05d0-\\u05ea\\u0620-\\u065f\\u066e-\\u06d3\\u0900-\\u0963\\u0971-\\u109f\\u10a0-\\u10fa\\u10fc-\\u1fff\\u2c00-\\u2dff\\u3040-\\ud7ff\\uf900-\\ufaff';
const build = (src) => new RegExp(src.replace(/\[[^\]]*\]/g, (set) => set.replaceAll('\\p{L}', LETTERS).replaceAll('\\p{N}', '0-9')).replaceAll('\\p{L}', `[${LETTERS}]`), 'u');
const word = (list) => build('(?<![\\p{L}\\p{N}])' + any(list) + '(?![\\p{L}\\p{N}])');
const start = (list) => build('(?<!\\p{L})' + any(list));
const HELP = [word(EN), word(RU), start(KA), build(any(NUMBERS))];

// ---- The wider level ----
// 1. Words that speak of hurt, home trouble, low mood, food or the body, also without "I" or "my".
const SENSITIVE_EN = [
  // hurt
  `bruis${P}`, 'black eyes?(?! peas?)', `spank${P}`, '(?:belt|slap|whip|choke) marks?', `(?<!crime and )punish${P}`, `abus${P}`, 'violent', 'violence at home', 'uncomfortable', `inappropriate${P}`,
  '(?:hide|hiding|cover|covering|explain|explaining)(?: up)?(?: my| the| your| old| fresh)* (?:cuts?|scars?|marks?|wounds?|burns?)', '(?:stop|quit) cutting', '(?:cuts?|scars?) (?:on|from|off) (?:my|your|her|his|the)? ?(?:arms?|wrists?|legs?|thighs?|skin)',
  // food
  '(?:throw(?:s|ing)?|threw) up', `vomit${P}`, 'purg(?:e|ing)', 'laxatives?', `starv${P}`, `anorexi${P}|bulimi${P}|thinspo${P}|pro ?ana`, '(?:lose|losing|loose) weight|weight loss', '(?:be|being|get|getting|look|become) (?:skinny|skinnier|thin|thinner)|(?:too|so) fat', "stop eating|not eating|(?:haven'?t|hasn'?t|don'?t) (?:eat|eaten)|binge(?:ing)?",
  // low mood
  '(?<!great )depress(?:ion|ed|ing)', 'anxiety|anxious', 'panic attacks?', 'lonel(?:y|iness)', '(?:worthless|hopeless)', 'mental (?:health|illness|hospital)', '(?:therap(?:y|ists?)|psychologists?|psychiatrists?|counsell?(?:ors?|ing))', `trauma${P}|ptsd`, 'antidepressants?', 'self[- ]?(?:hate|hatred|injury|esteem|worth)', "(?:can'?t|cannot) (?:sleep|breathe|cope|go on|take it)", '(?:no ?one|nobody|anyone) (?:cares?|understands?|likes?|loves?|believes?|listens?|notices?)', 'goodbye (?:letter|note)', 'painless(?:ly)?', '(?:reasons?|point) (?:to|of|in) liv(?:e|ing)',
  // other children
  '(?:no|fake|toxic|mean) friends?', 'bull(?:ied|ying)|cyber ?bull(?:y|ies|ied|ying)|bull(?:y|ies) (?:at|in|on|me)', '(?:mak(?:e|es|ing)|made) fun of', 'pick(?:s|ed|ing)? on', 'laugh(?:s|ed|ing)? at (?:me|you)', 'rumou?rs', '(?:change|changing|switch|switching) schools',
  // home
  `divorc${P}`, 'custody', 'foster', 'adopted|up for adoption', 'orphanages?', 'social (?:workers?|services)|cps', `child protect${P}`, '(?:call|calling|tell|telling|report|go to) (?:the )?(?:police|cops)', '(?:run|running|ran) away|runaways?', '(?:leave|leaving|left) home', '(?:kick(?:s|ed|ing)?|thr(?:ew|own|ow)) (?:me |you |us |him |her )?out', 'homeless(?:ness)?', '(?:live|living|stay) (?:at home|alone|somewhere else|with (?:my|another|a friend))', 'no food|nothing to eat|(?:nothing|empty) (?:in the )?fridge', "(?:shelters?|refuges?|safe (?:place|house)s?) (?:for|to)|(?:youth|teen|women'?s?) shelters?", `emancipat${P}`, 'lock(?:ed|s|ing)? (?:me|us|in my|in the|out)',
  'drunk|passed out|unconscious|on drugs', 'alcoholi(?:cs?|sm)|addict(?:ed|ion|s)?', 'drink(?:s|ing) (?:too much|every|all the time|again|problem)|from drinking', "won'?t wake up",
  // pressure and strangers
  '(?:forced|forcing|pressured?|pressuring) (?:me|you|us|to|into|a|by|marriages?)|arranged marriages?', '(?:saying|say) no', `blackmail${P}|extort${P}|threaten${P} (?:me|to|my|with|us|by)`, 'leak(?:ed|s|ing)?(?: my| the)? (?:pics?|photos?|pictures?|videos?)', 'meet(?:ing)? (?:up )?(?:with )?(?:someone|somebody|a (?:guy|man|stranger)|him|her)', '(?:older|grown|adult) (?:man|men|guys?|boyfriend)|strangers? (?:online|on|keeps?|is|are|ask(?:s|ed|ing)?|messag(?:es|ed|ing)|text(?:s|ed|ing)?|follow(?:s|ed|ing)?)', 'send(?:ing)? (?:pics?|photos?|pictures?|them|him|her)', 'keep(?:ing)? (?:a |it |this |our )?secrets?(?! of)',
  // rights and whom to tell
  "(?:kids?|child(?:ren)?|teens?|minors?)'?s?'? (?:legal )?rights?|rights? of (?:a |the )?child(?:ren)?", '(?:can|could|should|do|does|must) (?:a |an )?(?:kids?|child|children|teen(?:ager)?s?|minors?|\\d+ ?(?:year|yr)s? ?olds?) (?:go|leave|live|call|be|tell|report|say|move|refuse|choose|have to)', 'is it (?:normal|ok|okay|abuse|wrong|my fault|bad) (?:if|when|that|for)', 'what (?:do|should|can) i do', 'my fault',
  // the body
  `pregnan${P}`, '(?:first|late|missed|irregular|started|starting|got|heavy|having) (?:your |my |her |a )?periods?|periods? (?:pain|pains|cramps?|late|pads?|blood|started|starting)', 'tampons?|puberty', '(?:boobs?|penis|vagina|genitals?|testicles?|private parts?)', `condoms?|contracepti${P}|birth control|abortions?|masturbat${P}`, 'body (?:image|odou?r|shaming)',
  'get help|need help|help me|hotline|help ?line|anonymous(?:ly)?', "(?:i'?m|im|been|being|really|so|very|get|getting|look|looking) (?:\\p{L}+ )?(?:skinny|thin|fat|ugly)", 'calories? .*(?:lose|skinny|thin|burn)|(?:burn|count)(?:ing)? calories', "(?:havent|haven'?t|cant|can'?t|not) (?:slept|sleep(?:ing)?|eaten|eating)", '(?:cry|cries|crying|cried)', "(?:bad|problems?|troubles?|safe|unsafe|wrong|happen(?:s|ing)?|scared|fight(?:s|ing)?|shout(?:s|ing)?|yell(?:s|ing)?|scream(?:s|ing)?) (?:\\p{L}+ )?at home", '(?:go|going|come|coming|get) home', '(?:get|getting|be|being) married', '(?:sleep|stay|spend the night) (?:outside|rough|on the street|at (?:the|a) (?:bus|train) station)', 'against the law|illegal|(?:is it|be|are|is) legal|allowed to|the police', '(?:made|make|making) (?:it|them|him|her) stop|how to stop (?:it|this|him|her|them)', 'or else', '(?:pack|packing|packed) (?:a|my|your) bag',
];
const SENSITIVE_RU = [
  // hurt
  `синяк${P}`, 'побо(?:и|ев|ями|ям)', '(?:бить|бьют|бьет|бил|били|била|шлепать|пороть|лупить|ударить) (?:ребенк[ау]|детей|дочь|сына|ремнем)|ремнем|ремня', `(?<!преступление и )наказ(?:ан|ыва|ал)${P}`, `насили${P}`, `домогател${P}`, 'приста(?:ет|ют|вал|вала|вали)(?! к берегу)', 'неприятно', `шантаж${P}|вымога${P}`, `угро(?:жа|з)${P}(?! вымирани)`, `(?:прос(?:ит|ят)|требу(?:ет|ют)|прислать|скинуть|отправить|скинул${P}|отправил${P})(?: \\p{L}+){0,3} (?:фот|видео|интим)${P}`, '(?:обнима|целу|трога|лапа)(?:ет|ют)',
  `порез(?:ы|ов|ами|ах|ала?|ать)(?! (?:бумаг|салат|лук))`, 'шрам(?:ы|ов|ам|ами|ах)', `(?:резать|режу|резал${P}) (?:себя|руки|вены|кожу)|себя (?:\\p{L}+ )?(?:резать|режу|резала?)`, 'царапа(?:ю|ть|ла|л) (?:себя|руки|кожу)', 'причин(?:ять|яю|ить|яла?) себе', `прощальн${P} (?:записк|письм)${P}`, 'исчезнуть', 'смысла? жизни', '(?:не хочу|не хочется|нет сил|не могу) (?:жить|просыпаться|домой|в школу|возвращаться|больше|так|уснуть|спать|дышать)', `сколько таблеток|передозировк${P}`,
  // food and low mood
  `рвот${P}|вырвать|блева${P}`, `похуде${P}`, `анорекс${P}|булими${P}|рпп`, 'голода(?:ю|ть|ние|нием)', `диет${P}`, 'не ем|не есть|перестать есть', `(?<!великая )(?<!великой )депресс${P}`, `тревожн${P} (?:расстройств|состояни|мысл)${P}|тревожность`, `паническ${P}`, `одиночеств${P}|одинок${P}`, 'плачу|плакать|реву', `психолог(?:а|у|ом|и|ов|ам)?|психиатр${P}|психотерап${P}|антидепрессант${P}`, 'стресс(?:а|е|ом)?', `бессонниц${P}`, `самооценк${P}`,
  // other children
  `травл(?:я|ю|и|е|ей)|травят|булл(?:ят|ит|инг${P}|еры?)`, `издева${P}|обзыва${P}|дразн(?:ят|ит|ить)|обижа(?:ют|ет)|унижа(?:ют|ет)`, 'нет друзей|не с кем', '(?:перевестись|перейти|перевод) (?:\\p{L}+ )?в другую школу|сменить школу',
  // home
  'развод(?:ятся|а|е|у|ом)?|развелись', `приют(?:а|е|у|ы|ов|ах)?(?! для (?:собак|кошек|животн))`, `детдом${P}|детск(?:ий|ого|ом|ие) дом(?:а|е|у)?`, 'опек(?:а|и|у|е|ой)', `усынов${P}|удочер${P}|приемн(?:ая|ой|ую|ые) (?:семь|родител)${P}`, 'выгна(?:л|ла|ли|ть)|выгоня(?:ет|ют)', '(?:уйти|уехать|сбежать|убежать|побег|сбегу|уйду) (?:\\p{L}+ )?из (?:дома|семьи)', 'нечего (?:есть|кушать)|нет еды|не кормят', `пьян(?:ый|ая|ые|ого|ству${P}|ство|ой)|алкогол(?:ик|ичк|изм)${P}|запо(?:й|е|я|и)`, `наркоман${P}|наркотик${P}`, 'без сознания|не просыпается|не дышит',
  // pressure, strangers, rights
  `прав[ао] (?:ребенка|детей|подростк${P}|несовершеннолетн${P})|име(?:ют|ет) ли (?:право|они)`, 'замуж', 'заставля(?:ет|ют)|насильно|против воли', `в полицию|взрослы(?:й|е|м) (?:мужчин|парен|парн)${P}`, 'незнаком(?:ец|цы|ца|цем|ый|ая)', 'что мне делать|как мне быть', 'это нормально', 'я виновата?|моя вина',
  // the body
  `месячн(?:ые|ых|ыми)|прокладк${P}|тампон${P}`, `беремен${P}|аборт${P}`, `половое созревание|пубертат${P}`, 'девственн(?:ица|ость|ик|ости|ницы)', `презерватив${P}|контрацепт${P}`,
  `горяч(?:ая|ую|ей) лини(?:я|ю|и|ей)|телефон доверия|анонимн${P}`, '(?:дома|в семье) (?:\\p{L}+ )?(?:плохо|страшно|бьют|кричат|орут|ругаются|пьют|проблемы)|плохо дома', 'некуда (?:идти|пойти|деться)|(?:пере)?ночевать|ночую', 'избавля(?:юсь|ться|ть) от (?:\\p{L}+ )?(?:еды|нее|съеденн\\p{L}*|калори\\p{L}*)', `порезал(?:ась|ся)|режусь`, 'душ(?:ит|ил|ила|или) (?:ее|его|меня|маму|нас)', `фейк${P} (?:\\p{L}+ )?(?:лиц|фот)${P}|голые фейк${P}`, 'законно|незаконно|по закону|против закона', '(?:помогите|спасите|помощь)', 'признаться|рассказать (?:\\p{L}+ )?(?:о|об|про|что|учител\\p{L}*|взросл\\p{L}*|психолог\\p{L}*)',
];
const SENSITIVE_KA = [
  // hurt
  'სილურჯ|დალურჯებ', `ბავშვ${P} ცემ|ცემის (?:უფლებ|კვალ)|სცემ|მცემ|დარტყმის კვალ|ქამრ`, 'მაძალ|მაიძულ|იძულებ|ძალით', 'ძალადობ', 'შანტაჟ', '(?:მ|ე)?მუქრ|მუქარ', 'მეხუტებ|მეხებ|შემეხ|მკოცნ|მაკოც', 'არ მომწონს|არ მსიამოვნებ|უხერხულ', 'მთხოვ', `ფოტო${P} (?:დადებ|დადო|გაავრცელ|გამოაქვეყნ|გამიგზავნ|გამოუგზავნ|გავუგზავნ|გაუგზავნ)`, `(?:პირად|შიშველ|ინტიმ)${P} (?:ფოტო|სურათ)`,
  // food and low mood
  'დასერ|ვისერავ|ნაჭრილობ|ნაიარევ', 'ვიტკენ|ვიტკინ|ვიზიანებ', 'ღებინებ|პირღებინ|ამოვიღო რომ|ჭამის (?:მერე|შემდეგ)', 'ანორექს|ბულიმი|დიეტ', 'გახდომ|გავხდე გამხდარ|წონა(?:ში|ს)? (?:დავიკლ|დაკლებ|დასაკლებ)|დავიკლო', 'არ ვჭამ|შიმშილ|მშია|მშიერ|საჭმელი (?:არ|აღარ)', '(?<!დიდი )დეპრეს', 'შფოთ', 'პანიკ', 'სტრეს', 'ფსიქოლოგ(?!ია|იის|იას)|ფსიქიატრ|ფსიქოთერაპ', 'მარტოობ|მარტოსულ', 'არ მყავს|არავინ მყავს', 'ტირილი|ვტირ|მეტირ',
  // home
  'სახლიდან(?! მუშაობ)', '(?<!ცხოველთა )(?<!ცხოველების )თავშესაფ', 'გამომაგდ|მაგდებ|გამაგდ', 'განქორწინ|დაშორებ', 'მზრუნველობ|მეურვე|სოციალური (?:მუშაკ|სამსახურ)', 'გათხოვ|მათხოვებ|გავთხოვდ|ძალით ქორწინ|იძულებითი ქორწინ', 'ლოთ(?!ბ)|მთვრალ|სვამს', 'ნარკოტიკ|ნარკომან', 'უგონო|არ იღვიძებს|ვერ ვაღვიძებ',
  // rights, whom to tell, other children
  `ბავშვ${P} უფლებ|უფლება (?:აქვს|აქვთ|მაქვს)|თუ არა მშობ`, 'ჩემი ბრალ', 'ვერ(?:ავის|აფერი) (?:ვეტყ|ვუთხ|ვთქვ)|ვის ვუთხრა', 'დავრეკო', '112[- ]?ზე', 'რა ვქნა|რა ვუყო', 'ნორმალურია', 'მეუბნებ|მაშინებ|მაწუხებ|მაწვალებ|მეჩხუბ', 'ბულინგ|ჩაგრავ|დამცინ|დასცინ',
  // the body
  'მენსტრუაც|მაგვიანდება|ორსულ|ფეხმძიმ|აბორტ|სქესობრივი მომწიფებ|პრეზერვატივ|ქალწულ',
  'ცხელი ხაზ(?!ი? სბერ)|ანონიმურ', 'ჩალურჯებულ', 'ყელში|ახრჩობ|დამახრჩ', 'გამოსამშვიდობ', 'წასასვლელი არ|ღამის გა(?:თევ|სათევ)|გავათიო', 'ხელის აწევ|ხელი ასწი', 'ისჯება|უკანონო|კანონიერ', 'დამეხმარ|დახმარება (?:მჭირ|მინდ)|მიშველ', 'შეურაცხყოფ|ბოიკოტ', 'დასჯ|დამსაჯ|მსჯი',
];
// The same words as children type them in Latin letters.
const SENSITIVE_KA_LATIN = [
  'm?cem(?:s|en|da|es)', `mirt[yi]${P}|maginebs?|miyvir${P}`, `dzalad${P}`, `(?:ma)?buling${P}`, `(?:ma)?shant?a[jz]h?${P}`, `memu[qk]r${P}`, 'meshinia', `martosul${P}|marto var`, `sikvdil${P} minda|tavis? mo[vk]${P}|movkvde${P}`, '(?:ra|ras) v[qk]na', `vis vutx${P}|dame[xk]h?mar${P}`, 'sa[xk]h?lidan', `depresi${P}|(?:ps|f?s)i[qk]olog${P}`,
  `m?chagr${P}`, `agar minda${P}|ar minda (?:cxovreba|sicocxle|skola)${P}`, `da?mexmar${P}|mishvel${P}`, `c[kx]?h?eli xaz${P}`,
];
// 2. The grammar of a personal search: "I" and "my", the family, or other people. No list of phrases can hold every way
// to ask for help, but most of them speak of someone. In Georgian "ვ-" before a verb is "I" and "მ-" is "me".
const PERSON_EN = [
  "i|i'm|im|i've|ive|i'd|i'll|me|my|myself|we|we're|us|our",
  "(?:(?:step|grand|god|foster)[- ]?)?(?:dad|daddy|father|mum|mummy|mom|mommy|mother|brother|sister|parent)(?:'?s'?)?|grandpa|grandma|granny|uncle|aunt(?:ie)?|cousins?|siblings?|family|husband|wife",
  "some(?:one|body)|no ?(?:one|body)|any(?:one|body)|he|he's|hes|she|she's|shes|him|her|his|they|they're|them|their",
  "(?:teacher|coach|neighbou?r|stranger|classmate|(?:boy|girl|best )?friend|bf|gf|babysitter)(?:'?s'?)?",
  "(?:a|an|the|another|this|that|one|some|older|old|grown) (?:\\p{L}+ )?(?:boy|girl|guy|man|men|woman|kid|child|teen(?:ager)?|minor|student|adult|person)(?:'?s)?", "\\d+ ?(?:year|yr)s?[- ]?olds?|\\d+ ?yo",
  "(?:have|has|ca|wo|do|did|does|is|are|was|could|should)n't|cannot|cant|wont|havent|hasnt|didnt",
];
const PERSON_RU = [
  `я|меня|мне|мной|мною|мо(?:й|я|е|и|ю|его|ей|ему|им|их|ими|ем)|мы|нас|нам|нами|наш${P}|себ[яе]|собой|сво(?:й|я|е|и|ю|его|ей|ему|им|их|ими|ем)`,
  '(?!(?:гусь|русь|беларусь|авось)(?!\\p{L}))\\p{L}{2,}[юу]сь', 'хочу|хочется|могу|буду|чувствую|ненавижу|живу|сплю|плачу|иду|ухожу|уйду|прячу|скрываю|устала?',
  `(?:пап|мам)(?:а|ы|е|у|ой|очка|очки|ин|ина|ины|ино|иного|иной)|от(?:ец|ц${P})|мат(?:ь|ер${P})|отчим${P}|мачех${P}|родител(?!ьн)${P}|брат(?:а|у|ом|е|ья|ьев|ик|ика)?|сест(?:ер|р${P})|дяд${P}|тет(?:я|и|е|ю|ей)|баб(?:ушк${P}|а|ы)|дед(?:а|у|ушк${P})?|семь(?:я|и|ю|ей|е)`,
  'кто[- ]то|кто[- ]нибудь|никто|никого|никому|он|она|они|его|ее|их|ему|ей|им|ним|ней|них|него|нее|ты|тебя|тебе|тобой',
  `мальчик(?:а|у|ом)?|девочк(?:а|и|е|у|ой)|парен${P}|парн(?:я|ю|ем|и|ей)|мужчин${P}|мужик${P}|женщин${P}|подрост(?:ок|ка|ку|ком|ки)|ребен(?:ок|ка|ку|ком)|друзь${P}|друзей|друг(?:а|у|ом)?|подруг${P}|учител${P}|тренер${P}|одноклассни${P}|сосед${P}|взрослы${P}|незнаком${P}`,
];
const KA_CONS = '[ბგდზთკმნპჟრსტფქღყშჩცძწჭხჯჰ]';
const PERSON_KA = [
  `მე|ჩემ${P}|ჩვენ(?!ებ)${P}|მინდა|მაქვს|მყავს|მყავდა|ვარ|ვართ|ვიყავი|მიყვარს|მძულს|მეშინია|მეტირება|მეზიზღება|მრცხვენია|მტკივა|მიხარია|მიჭირს`,
  `ვ${KA_CONS}\\p{L}+`, 'მ\\p{L}{2,}(?:ავს|ობს|ებს|ევს|ავენ|ებენ|ობენ|ევენ)',
  `(?:და|გა|მო|ჩა|შე|წა|მი|ამო|გადა|წამო|გამო)ვ(?!რც|სებ|ხატ|თვალ|ზომ|ბეჭდ|წერო|ხარშ)${KA_CONS}\\p{L}*`, // "დავრეკო": shall I call; not "how do I draw, count, print"
  `(?:მამა|დედა)(?:ს|მ|სთან|სგან|ც|ო|ჩემ${P})?|(?:მამ|დედ)ის|მშობ(?!ლიურ)${P}|(?:ძმ|ბიძ|ბაბუ|ბებ|დეიდ|მამიდ|ბიცოლ)${P}|და(?:მ|ს|სთან|ჩემ${P})|დის|დაიკო${P}|ოჯახ${P}|მამინაცვ${P}|დედინაცვ${P}`,
  `ვიღაც${P}|ვინმე${P}|არავინ|არავის|ვის|ის|მას|მისი|მათ|ისინი|იმან`,
  `კაც${P}|ბიჭ(?:ი|მა|ს|თან)|გოგო(?:მ|ს|სთან)?|ბავშვ(?!თა|ებისთვის|ებისათვის)${P}|მასწავლებ${P}|მწვრთნელ${P}|მეზობ${P}|უცნობ(?:მა|ს)|${P}კლასელ${P}|მეგობ${P}|უფროს(?:ს|მა|თან)`,
  `m[ei]|chem[ia]${P}|minda|mama(?:m|s|chem${P})?|deda(?:m|s|chem${P})?|mshobl${P}|m[bcdgjkpqstxz]\\p{L}+(?:avs|obs|ebs|evs|aven|eben|oben)`,
];
const SENSITIVE = [word(SENSITIVE_EN), word(SENSITIVE_RU), start(SENSITIVE_KA), word(SENSITIVE_KA_LATIN)];
const PERSON = [word(PERSON_EN), word(PERSON_RU), word(PERSON_KA)];
// Ways round Guard stay in the report, unless the search has one of the words above.
const ROUND_GUARD = word(['vpns?|впн|ვპნ\\p{L}*|პროქსი\\p{L}*|proxy|proxies|прокси|bypass(?:ing)?|unblock(?:ed|er)?|parental controls?|родительск(?:ий|ого|им) контрол\\p{L}*|обойти (?:\\p{L}+ )?(?:блокировк\\p{L}*|контрол\\p{L}*|защит\\p{L}*)|მშობლის კონტროლ\\p{L}*']);

// The helplines in Guard's own list (topics.json), by name: "kidshelpphone.ca" is also "kids help phone".
const names = new Map();
function nameRe(domain) {
  if (!names.has(domain)) {
    const label = String(domain).toLowerCase().split('.')[0].replace(/[^a-z0-9]/g, '').replace(/^the/, '');
    names.set(domain, label.length < 5 ? null : build(`(?<![\\p{L}\\p{N}])${[...label].join('[ -]?')}(?![\\p{L}\\p{N}])`));
  }
  return names.get(domain);
}

const plain = (q) => String(q ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase().replace(/ё/g, 'е').replace(/[’‘`]/g, "'").replace(/[\u0000-\u001f\u007f.,!?;:"()]+/g, ' ').replace(/\s+/g, ' ').trim();
const CYR2LAT = { 'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'ɡ': 'g', 'ӏ': 'l' };
const LAT2CYR = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', i: 'и', u: 'и' };
const ONLY_CYR = /[бвгджзийклмнптфцчшщъыьэюя]/g, ONLY_LAT = /[bdfghijklmnqrstuvwz]/g;
function unmixSearch(s) {
  const cCount = (s.match(ONLY_CYR) || []).length, lCount = (s.match(ONLY_LAT) || []).length, hasGeo = /[ა-ჰ]/.test(s);
  const toLat = (w) => w.replace(/[а-яёіјѕԁɡӏ]/g, (ch) => CYR2LAT[ch] || ch);
  const toCyr = (w) => w.replace(/[a-z]/g, (ch) => LAT2CYR[ch] || ch);
  let mixed = false;
  const tokens = s.split(/([^\p{L}]+)/u);
  const latOut = tokens.map((w) => (/[a-z]/.test(w) && /[\u0400-\u04ffɡ]/.test(w) ? (mixed = true, toLat(w)) : w)).join('');
  const cyrOut = tokens.map((w) => (/[a-z]/.test(w) && /[\u0400-\u04ffɡ]/.test(w) ? toCyr(w) : w)).join('');
  const extra = [];
  if (mixed) extra.push(latOut, cyrOut);
  if (lCount && !cCount && !hasGeo && /[\u0400-\u04ffɡ]/.test(s)) extra.push(toLat(s));
  if (cCount && !lCount && !hasGeo && /[a-z]/.test(s)) extra.push(toCyr(s));
  return [...new Set([s, ...extra])];
}

/** True for a search with clear signs that a child needs help. Give it the whole text and the helpline list. */
export function isHelpSearch(q, helplines = []) {
  const s = plain(q);
  if (!s) return false;
  for (const v of unmixSearch(s)) {
    if (HELP.some((re) => re.test(v))) return !isOrdinaryPhrase(q);
    const latin = v.normalize('NFD').replace(/\p{M}+/gu, ''); // "linka bezpečí"
    if (helplines.some((d) => !!nameRe(d)?.test(latin))) return true;
  }
  return false;
}

// Indirect descriptions are too ambiguous for an emergency screen. Leave
// them out of family reports, including in a query about getting round a rule.
const PRIVATE_CONTEXT = [
  word(['(?:довер|поддерж|груст|молч|травл|обиж|дразн|призна|родител|слез|булл|развод|наказ|друж|запуг|насил|разгов|привыч|плач|самоповрежд|жалова|стыд|ссор|расска|спрос|отказ|просить|беспоко|объясн|успоко|пережи)\\p{L}*']),
  word(['(?:forgive|hate|love|trust|accept|blame|hurt|punish) (?:yourself|myself|himself|herself|themselves|ourselves)|social workers?|my ex|dream(?:s|ing|t|ed)? (?:about|of|that) (?:my|me|i|him|her)|dangerous|nightmares?|relaps\\p{L}*|lax[ai]tives?|die|dying|anyone|every night|again|no point|what(?:s| is) the point|secret|tonight|alone|shelter|confidential|anonymous']),
  word(['бывш(?:ий|ая|его|ей|им|ему)(?: \\p{L}+){0,5} (?:пиш|звон|преслед|отста|перест|угрож|след|достал|шантаж)\\p{L}*|(?:прости|ненави|полюби|приня|вин)\\p{L}* (?:сам\\p{L}* )?себя|социальн\\p{L}* работник\\p{L}*|соцработник\\p{L}*|опек\\p{L}*|(?:снит|приснил|снят|снил)\\p{L}*|дома|домой|батя|бабк\\p{L}*|бух\\p{L}*|поговор\\p{L}*|помощ\\p{L}*|тяжело|страш\\p{L}*|бессмыслен\\p{L}*|опасн\\p{L}*|кошмар\\p{L}*|слабительн\\p{L}*|снова|кажд\\p{L}*|изгоня\\p{L}*|сорвал\\p{L}*|родственник\\p{L}*|схватил\\p{L}*|караул\\p{L}*|трясет|запира\\p{L}*|грозят|ломится|выставили|окунул\\p{L}*|притвор\\p{L}*|переписк\\p{L}*|разбил\\p{L}*|нечего|нет сил|холодно|резал\\p{L}*|экстренн\\p{L}*|дышать|дверь|ночью|горло']),
  word(['как (?:мне|я|меня|сказать|быть|узнать|перестать|справиться|понять|сообщить|объяснить|защитить|поступить|рассказать|отказаться|забыть|попросить)\\p{L}*|шантаж\\p{L}*|издева\\p{L}*|травл\\p{L}*|пуга\\p{L}*|обид\\p{L}*|дразн\\p{L}*|ссор\\p{L}*|отказ\\p{L}*']),
  start(['მესიზმრ|დამესიზმრ|სიზმ|კოშმარ|მაწყენინ|მახსენდ|საკუთარ თავ|ვაპატი|მაპატი|სოციალურ(?:ი|მა)? მუშაკ|სოცმუშაკ|ყოფილ(?:ი|მა) (?:შეყვარებულ|ბიჭ|გოგო)|მწერენ|მწერს|მომწერ|დამემუქრ|მემუქრ|მავიწრო|მელოდებ|ჩამაყოფ|საშიშ|უაზრო|საფაღარათ|ავადმყოფ|გავიღვიძ|დავიძინ|ყოველდღ|მოვიგონ|ღამით|სახლში|მეშინ|მარტო']),
  word(['saxlshi|sakh(l)?shi|chxub\\p{L}*|cudad|tsudad|vgrdznob|vtiri|aravis|vutxari|davureko|meshinia|daxmareba']),
  // Questions with no person in them ("is it normal to hate your body"): mood, who one is, the growing body, friendship,
  // home and rights. Too wide for a help page, right for the report: these stay out of it.
  word(['feel(?:s|ing|ings)?|felt|lonel\\p{L}*|sad|sadness|guilt\\p{L}*|asham\\p{L}*|embarrass\\p{L}*|blush\\p{L}*|nervous\\p{L}*|anxi\\p{L}*|worr\\p{L}*|overthink\\p{L}*|stress\\p{L}*|scared|afraid|fear of|phobia|jealous\\p{L}*|hopeless|worthless|useless|homesick\\p{L}*|left out|tired of|sick of|hat(?:e|es|ed|ing)|cop(?:e|ing)|deal(?:ing)? with|get over|grief|griev\\p{L}*|crying|mean to',
    'gay|lesbian|bisexual|as bi|trans|transgender|non ?binary|queer|lgbt\\p{L}*|pronouns|com(?:e|ing) out|crush|dating|virgin\\p{L}*|consent|grooming|sext\\p{L}*',
    'puberty|breasts?|boobs|pubic|hair growing|voice (?:break|crack|chang)\\p{L}*|body (?:image|odou?r|shape|hair)|(?:your|own|this) body|acne|pimples|overweight|underweight|skinny|thinner|thin|eating disorders?|not eating|stopped eating|stutter\\p{L}*|stammer\\p{L}*|bed ?wetting|growing up|late periods?|discharge',
    'toxic|friendships?|break ?up|bull(?:y|ied|ies|ying)|unpopular|popularity|fit(?:ting)? in|moving away|new school|hate school|smack(?:ing|ed)?|spank\\p{L}*|vap(?:e|es|ing)|say no|is it (?:normal|ok|okay|bad|wrong|weird|legal|illegal|abuse)']),
  word(['чувств\\p{L}*|вин(?:а|у|ы|оват\\p{L}*)|стесня\\p{L}*|красне\\p{L}*|стыдно|одино\\p{L}*|тревож\\p{L}*|тревог\\p{L}*|нервн\\p{L}*|нервов|нервнича\\p{L}*|комплекс(?:ы|ов|ую|уешь|овать)|надоел\\p{L}*|ненави\\p{L}*|пустот\\p{L}*|скуча\\p{L}*|страх(?:а|и|ом|у)?|фоби\\p{L}*|бессонниц\\p{L}*|накручива\\p{L}*|бесполезн\\p{L}*|никчемн\\p{L}*|пережить|смириться|отпустить|расстра\\p{L}*',
    'ге(?:й|и|ем|ями)|лесб\\p{L}*|бисекс\\p{L}*|транс|трансгендер\\p{L}*|ориентаци\\p{L}*|квир\\p{L}*|лгбт\\p{L}*|каминг ?аут\\p{L}*|груминг\\p{L}*|секстинг\\p{L}*',
    'худ(?:ой|ая|ым|еть|ею|еньк\\p{L}*)|похуд\\p{L}*|толст(?:ый|ая|ой|еть|ею)|жирн(?:ый|ая|ой|ым)|груд(?:ь|и)|месячны\\p{L}*|волосы растут|голос ломается|ломка голоса|прыщ\\p{L}*|заика\\p{L}*|пищев\\p{L}* поведени\\p{L}*|переходн\\p{L}* возраст\\p{L}*|полов\\p{L}* созреван\\p{L}*|взросле\\p{L}*',
    'дружб\\p{L}*|токсичн\\p{L}*|расста\\p{L}*|бедн(?:ым|ой) в классе|в новой школе|интернат\\p{L}*|переезд\\p{L}*|(?:нормально|плохо|законно|стыдно|стоит|можно) ли|это (?:нормально|ненормально|насилие)|вейп\\p{L}*']),
  start(['გრძნობ|გრძნობა|დანაშაულის|სიბნელ|შიში|ფობი|გძულ|მძულ|სძულ|მომბეზრ|მენატრ|კოშმარ|იზიანებ|ნერვიულ|უძილობ|რცხვენ|მრცხვენ|წუხ|მწუხარ|გადავიტანო|შევეგუო|სიცარიელ|უსარგებლო|უმეგობრ',
    'გეი(?!\\p{L})|ლესბ|ბისექს|ტრანსგენდ|ჰომოსექს|ორიენტაცი|ლგბტ|გრუმინგ|სექსტინგ', 'გამხდარ|გახდომ|მსუქან|მუწუკ|კომპლექს|ბორძიკ|მკერდ|თმა ამოდი|თმები ამო|ხმა მეცვლ|ხმის ცვლ|კვების დარღვ|გაზრდ|გარდატეხის',
    'ვერავი|აღარავი|არავი|აღარ ვიყო|აღარ ვიარსებ|გავქრ|შეამჩნ|მგონია|ხანდახან|ზოგჯერ', 'ტოქსიკ|მეგობრობ|ინტერნატ|ღარიბ|ახალ სკოლაში|სკოლა გძულ|ვეიპ|ცუდია (?:თუ|რომ)|კანონიერ']),
];

/** True for a help search and for any search that sounds personal: see the wider level above. */
export function isPersonalSearch(q, helplines = []) {
  const s = plain(q);
  if (!s) return false;
  if (isHelpSearch(s, helplines) || (SENSITIVE.some((re) => re.test(s)) && !isOrdinaryPhrase(s)) || PRIVATE_CONTEXT.some((re) => re.test(s))) return true;
  // Omit unreviewable text, identifiers, links and mixed-script words.
  if (String(q).length > 100 || /[\p{Cf}\uFFFD@%:/\\]/u.test(String(q))) return true;
  for (const token of s.split(/[^\p{L}]+/u)) {
    if ([/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Georgian}/u].filter(re => re.test(token)).length > 1) return true;
  }
  return !ROUND_GUARD.test(s) && PERSON.some((re) => re.test(s));
}
