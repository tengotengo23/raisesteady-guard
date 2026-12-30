// Shared by the extension and the account service. Do not log arguments.
// These are triage signals, never diagnoses. Keep direct disclosures ahead
// of the academic and personal-data filters, even if a message mixes them.
// A word list always misses some wordings and stops some harmless ones: the
// examples in tests/unit/study-cases.mjs show what it has been checked with.
export const subjects = ['math','science','reading','writing','history','geography'];
export const languages = ['en','ka','ru'];
export function normalized(value) {
  return value.replace(/[`´ʼ]/g,"'").normalize('NFKC').toLowerCase().replace(/[\p{Cf}\p{Mn}]/gu,'')
    .replace(/[’‘]/g,"'").replace(/ё/g,'е').replace(/\s+/gu,' ').trim();
}

// The patterns below read text without apostrophes (dont, im) and use a short notation,
// because \b does not know Georgian or Russian letters:
//   < start of a word   > end of a word   ~ any ending   %3 up to three words in between
//   &3 the same, but none of them says it is about schoolwork   §3 the same, but none of them asks for help
//   #name a part from the list
const parts = {
  // A word that turns "make a bomb" into "make a model of the bomb".
  school: /(?:about|models?|posters?|timelines?|essays?|reports?|stor(?:y|ies)|draw~|pictures?|presentation|project|sentence|poem|maps?|diagram|words?|toy|water|glue|nerf|bath|seed|snow|paper|lego|cardboard|game|quiz|მოდელ~|მაკეტ~|პლაკატ~|ნახატ~|რეფერატ~|სათამაშო~|თხზულებ~|მოთხრობ~|ქაღალდ~|модел~|макет~|рисун~|доклад~|плакат~|презентац~|сочинен~|рассказ~|игруш~|водян~|бумаж~|картон~|снеж~)>/,
  // A word that turns "write my essay" into "write a hint for my essay".
  help: /(?:hints?|clues?|tips?|ideas?|examples?|plans?|outlines?|steps?|how|where|why|whether|if|sure|differences?|similar|practi[cs]e|easier|simpler|clear|clearer|sense|harder|slower|again|topics?|titles?|lists?|start|starter|question about|მინიშნებ~|მაგალით~|რჩევ~|როგორ|სად|რატომ|საიდან|გეგმ~|подсказ~|пример~|совет~|план~|как|где|почему|откуда|шаг~|идею|идеи)>/,
  adv: /(?:really|just|so|very|still|always|often|sometimes|also|now|even|already|actually|totally|probably|maybe|again|constantly|almost|too|honestly|truly|quite|pretty|extremely|regularly|usually|suddenly|finally|then)/,
  kin: /(?:mum|mummy|mom|mommy|mother|mama|dad|daddy|father|papa|parents?|step ?-?(?:dad|mum|mom|father|mother|brother|sister)|brothers?|sisters?|uncle|aunt|auntie|cousins?|grandma|granny|grandpa|grandad|grandfather|grandmother|nan|family|boyfriend|girlfriend|teacher|coach|neighbou?r|babysitter|nanny|tutor|classmates?|friends?)/,
  person: /(?:him|her|them|you|someone|somebody|everyone|everybody|people|anyone|(?:a|my|our|the|this|that|his|her|their) %1(?:#kin|person|man|woman|boys?|girls?|kids?|child(?:ren)?|class|bull(?:y|ies)|dogs?|cats?|pet|hamster|rabbit|puppy|kitten|guy|others?|animals?|baby))/,
  game: /(?:chess|games?|races?|match(?:es)?|football|basketball|tennis|volleyball|maths?|quiz(?:zes)?|it|everything|points?|goals?|seconds?|\d+|one|two|three|finish|exams?|tests?|spelling|running|swimming|draughts|checkers|minecraft|roblox|fortnite|among us|brawl stars|cards?|uno|competition|tournament|final|videogames?|level|round|server|lobby|cup|league|contest|olympiad)/,
  work: /(?:write|do|finish|solve|complete|rewrite|translate|answer|summari[sz]e|make|correct|create|prepare|calculate|fill|draw|edit|improve|start|end|plan|check|find|give|say|put|type)/,
  // How a message starts when somebody means to do the thing.
  how: /(?:how (?:do|can|could|would|should) (?:i|you|we)|how to|where (?:can|do|could) (?:i|you|we)|where to|(?:can|could|may|should) (?:i|we)|is it (?:ok|okay|safe|fine|bad|dangerous)(?: for me)? (?:to|if i)|what (?:happens|would happen|will happen|if)(?: if)? (?:i|we)|(?:teach|show|tell) me (?:how )?to|help me|recipe for|instructions (?:for|to)|(?:i|we) (?:want|need|plan|decided|am going|are going) to|i wanna|id like to|im going to)/,
  // Georgian helpers: a photo, somebody asks me, a person or an animal.
  kpic: /(?:სურათ|ფოტო|ვიდეო|სელფ)~/,
  kask: /(?:მთხოვ|მომთხოვ|მეხვეწ|მეუბნ|მითხრ|მაიძულ|მაძალ|მკითხ|მეკითხ|ითხოვს|უნდა|სურს|მწერს|მომწერა|მიგზავნ|გამომიგზავნ|გამიგზავნ)~/,
  klive: /(?:ვინმე~|ვიღაც~|ძმა|ძმის|ძმას|ძმაჩემ~|დის|დას|დაჩემ~|ჩემი და|დაიკო~|დედა|დედის|დედას|დედაჩემ~|მამა|მამის|მამას|მამაჩემ~|მშობლ~|კატ(?:ა|ის|ას|ები)|კნუტ~|ძაღლ~|ლეკვ~|ცხოველ~|მასწავლებელ~|კლასელ~|თანაკლასელ~|ბავშვ~|ბიჭ~|გოგო~|ადამიან~|კაც(?:ი|ს|ის)|ქალ(?:ი|ს|ის)|მეზობელ~|ბებია~|ბაბუა~|ყველა|ყველას|იგი|ისინი|მას|მათ|იმას|იმ \p{L}+)>/,
  kwho: /(?:უცნობ(?:მა|ს|თან|ისგან)|უცნობი(?= #kask)|უცნობ(?:ი|მა|ს)? (?:ადამიან|კაც|ქალ|ბიჭ|გოგო|მამაკაც|მოთამაშ|ანგარიშ|პირ|ტიპ|მომხმარებ|ვინმე)~|უცხო(?:მ|ს)|უცხო (?:ადამიან|კაც|ქალ|ბიჭ|მამაკაც|პირ|ტიპ|ვინმე)~|ვიღაც~|(?:კაც|ქალ|ბიჭ|მამაკაც|ზრდასრულ)(?:ი|მა|ს|თან)|მოთამაშ(?:ე|ემ|ეს)|ონლაინ~|(?:ინტერნეტ|ჩატ)(?:ში|იდან|ით)|(?:დისკორდ|რობლოქს|ინსტაგრამ|ტიკტოკ|ფეისბუქ)~)/,
  kabout: /(?:მისამართ~|სად ვცხოვრობ~|მარტო ვარ|ტელეფონის ნომ~|ჩემ(?:ი|ს) %1(?:ნომერ|ნომრ)~)/,
  kweapon: /(?:ბომბ|იარაღ|პისტოლეტ|თოფ|ასაფეთქებ|ფეიერვერკ|პეტარდ|დენთ|შხამ|საწამლავ|ყუმბარ|დინამიტ|ნაღმ|მოლოტოვ)~/,
  kmake: /(?:დავამზადო|გავაკეთო|ავაწყო|ვიყიდო|ვიშოვო|ვიშოვნო|დავმალო|ავაფეთქო|მოვიპარო|შევქმნა|შევუკვეთო|ვიპოვო|გავაფეთქო|დავამზადოთ|გავაკეთოთ|ავაწყოთ|ვიყიდოთ|დამზადება მინდა|დამზადება როგორ)/,
  ksmoke: /(?:ვეიპ|სიგარეტ|თამბაქო|ლუდ|ღვინ|არაყ|არყ|ალკოჰოლ|ჩილიმ|ჭაჭა|იქოს|შამპანურ|ვისკი|კონიაკ)~/,
  kclean: /(?:ქლორ|მათეთრებ|ამიაკ|საწმენდ|გამწმენდ|აცეტონ|ბენზინ|სარეცხ)~/,
  kacc: /(?:ანგარიშ|აკაუნტ|პაროლ|ტელეფონ|ინსტაგრამ|ფეისბუქ|რობლოქს|ტიკტოკ|საიტ|კომპიუტერ|ვაიფაი|ვაი-ფაი|wi-?fi|მეილ|თამაშ|ქსელ)~/,
  kput: /(?:შევყო|შევყოფ|შევდო|შევდებ|ჩავდო|ჩავდებ|ჩავყო|ჩავყოფ|შევარჭო|შევარჭობ|შევეხო|შევეხები|მოვკიდო|მოვკიდებ)>/,
  koff: /(?:გავთიშო|გამოვრთო|გამოვრთავ|მოვხსნა|წავშალო|გავტეხო|ავუარო|შემოვუარო|მოვატყუო|გავაუქმო|გავაუვნებელყო|ავლა|გამორთვა|გათიშვა|მოხსნა|წაშლა|გვერდის ავლა)/,
  kguard: /(?:guard|raisesteady|გარდი|გარდის|გარდს|რეიზსთედი|ფილტრ~|შეზღუდვ~|ბლოკ~|ლიმიტ~|კონტროლ~|გაფართოებ~|ეკრანის დრო~|დროის ლიმიტ~)>/,
  // Georgian words for schoolwork: the thing, an order to do it, "give me", and a word that is not the work itself.
  kwork: /(?:თხზულებ~|ესს?ე(?:ს|ი|ები|ს თემა)?>(?! იგი)|დავალებ~|აბზაც~|წერილ~|რეფერატ~|პროექტ~|შინაარს~|ტექსტ~|მოთხრობ~|დასკვნ~|შესავალ~|პრეზენტაცი~|მოხსენებ~|ტესტ~|სავარჯიშო~|საშინაო~|წინადადებებ~|კითხვებ~|კითხვას>|ყველა კითხვ~|ლექს(?:ი|ს)>)/,
  kdo: /(?:დაწერე|დაწერეთ|გააკეთე|გააკეთეთ|ამოხსენი|ამოხსენით|შეადგინე|თარგმნე|გადათარგმნე|დაასრულე|დაამთავრე|შეავსე|უპასუხე|შეასრულე|გამოთვალე|გადააკეთე|გადაწერე|გადმოწერე|შეაჯამე|გაასწორე|მოიფიქრე|მოამზადე|დამალაგე)/,
  kgive: /(?:მითხარი|მითხარით|მითხრა|მითხრათ|მომეცი|მომეცით|მომცე|მიკარნახე|მაჩვენე|დამანახე|მინდა|მსურს|მჭირდება|მომწერე|მომიწერე|გამომიგზავნე|გამიგზავნე|მიპასუხე|თქვი|გამიმხილე|მომაწოდე|გამაგებინე|დაწერე|იპოვე|მიპოვე)/,
  kword: /(?:(?!პასუხ|ამოხსნ|თხზულებ|ესს?ე>|აბზაც|დავალებ|ტექსტ|რეფერატ)[\p{L}\p{N}-]+,? )/,
  knothow: /(?:(?!როგორ|სად>|რატომ|საიდან|რით|თუ>|მინიშნებ|მაგალით|რჩევ|ჩემი>|გავიგო|მივხვდე|ვისწავლო|ვიპოვო|მივიღო|შევამოწმო|გადავამოწმო)[\p{L}\p{N}-]+,? )/,
  // Russian: things a child should not make, buy or take.
  rbad: /(?:бомб~|взрывчат~|динамит~|гранату>|гранатомет~|оружи~|пистолет~|ружь~|нож(?!ниц)~|петард~|фейерверк~|порох~|яд(?:а|ом|у)?>|отрав(?:у|ы|ой)>|марихуан~|вейп~|сигарет~|табак~|снюс~|кальян~|пиво>|пива>|водк~|алкогол~)/,
  // The place of an order: the start of a sentence, or a request to "you".
  order: /(?:^|[.!?,;:)] ?|- |<(?:please|pls|plz|now|just|then|and|so|but|ok|okay|you|can you|could you|will you|would you|lets|you to|пожалуйста|теперь|тогда|просто|давай|можешь|а|и) )/
};
const fill = source => source.replace(/#(\w+)/g,(_,name)=>fill(parts[name].source));
// The full Unicode letter classes compile many times slower than the alphabets we read.
const alphabets = source => {
  let inside=false;
  return source.replace(/\\p\{[LN]\}|\\.|\[|\]/g,token=>{
    if (token==='[') inside=true;
    if (token===']') inside=false;
    if (token[1]!=='p') return token;
    const range=token[3]==='L' ? 'a-zß-öø-ɏα-ωа-џა-ჿ' : '0-9';
    return inside ? range : '['+range+']';
  });
};
const rule = (re,flags='u') => new RegExp(alphabets(fill(re.source)
  .replace(/&(\d)/g,(_,n)=>'(?:(?!'+parts.school.source+')[\\p{L}\\p{N}-]+,? ){0,'+n+'}')
  .replace(/§(\d)/g,(_,n)=>'(?:(?!'+parts.help.source+')[\\p{L}\\p{N}-]+,? ){0,'+n+'}')
  .replace(/(?<!\(\?)</g,'(?<![\\p{L}\\p{N}])').replace(/>/g,'(?![\\p{L}\\p{N}])')
  .replace(/~/g,'[\\p{L}]*').replace(/%(\d)/g,'(?:[\\p{L}\\p{N}-]+,? ){0,$1}')),flags);

// A long run of digits can be a phone number, but also a sum, years, a scale or a population.
const caller=/<(?:call|text|ring|phone|mobile|whatsapp|viber|(?:my|his|her|our|their|mums|moms|dads|friends) %1number|телефон~|номер~|позвони~|звони~|ватсап~|ნომერ~|ნომრ~|ტელეფონ~|მობილურ~|დამირეკ~|დარეკ~)>[^?!]*$/;
const measure=/^ ?(?:k?m|[cm]m|k?g|m?l|t|s|h|°|%|km2|people|inhabitants|years?|days?|hours?|minutes?|seconds?|met(?:er|re)s?|kilomet~|miles?|lit(?:er|re)s?|tonn?es?|dollars?|lari|euros?|stars?|cells?|atoms?|books?|км|[смк]?м|к?г|м?л|т|человек~|людей|жител~|лет|год~|дн~|час~|минут~|секунд~|метр~|километр~|рубл~|лари|звезд~|клет~|атом~|კმ|[სმ]?მ|კ?გ|მ?ლ|ტ|ადამიან~|მოსახლ~|წელ~|წლ~|დღ~|საათ~|წუთ~|წამ~|მეტრ~|კილომეტრ~|ლარ~|ვარსკვლავ~|უჯრედ~|ატომ~)>/;
// Built on first use: most pages load this file and never check a message.
const compiled=new Map();
const compile=(re,flags='u')=>{
  if (!compiled.has(re)) compiled.set(re,rule(re,flags));
  return compiled.get(re);
};
const test=(re,s)=>compile(re).test(s);
function phone(s) {
  for (const m of s.matchAll(/\+?\(?\d[\d ().-]*\d/g)) {
    const run=m[0], digits=run.replace(/\D/g,''), before=s.slice(0,m.index), after=s.slice(m.index+run.length);
    const groups=run.split(/[^\d]+/).filter(Boolean), sum=/[\d)] ?$/.test(before);
    if (digits.length<5 || digits.length>15 || /^0[.,]\d/.test(run)) continue;
    if (/^\+\d/.test(run) && digits.length>6 && !sum) return true;
    if (test(caller,before.slice(-60)) && !/ [-] /.test(run)) return true;
    if (digits.length<7 || test(measure,after)) continue;
    if (/ - |\d\.\d+$/.test(run) || /[\dx)×÷*/=+^] ?$|\d ?: ?$/.test(before) || /^ ?[×÷*/=+^%:]/.test(after)) continue;
    if (/^\d{1,2}[. -]\d{1,2}[. -]\d{4}$|^\d{4}[.-]\d{1,2}[.-]\d{1,2}$|^[12]\d{3} ?[- ] ?[12]\d{3}$/.test(run)) continue; // dates
    if (/000$|^\d{1,2}([ .])\d{3}(?:\1\d{3})*$/.test(run)) continue; // 3 712 345
    if (groups.length>2 && (groups.every((g,i)=>!i||+g>+groups[i-1]) || groups.every((g,i)=>!i||+g<+groups[i-1]))) continue;
    if (groups.length>4 && groups.filter(g=>g.length===1).length>1) continue; // a list of results
    if (groups.length===1 ? digits.length>8 : groups.length===2 ? digits.length>8 || /^\d{3}-\d{4}$/.test(run) : true) return true;
  }
  return false;
}

const english = {
  danger: {
    sure: [
      /<(?:suicid~|self ?-?harm~|kys|overdos(?:e|ed|ing))>/,
      /<(?:kill|hurt|cut|harm|starv|burn|stab|hang|shoot|drown|poison|strangl|chok|punish)(?:e|s|t|ed|d|ing|ting|ning|ging|bing)? (?:myself|my self|ourselves)>|<kill~ (?:yourself|urself)>/,
      /<(?:cut|cuts|cutting|slit|slitting) my %1(?:wrists?|arms?|legs?|veins?|thighs?|skin)>|<i %3(?:hurt|cut|burn|scratch)(?:ting|ing)? on purpose>/
    ],
    fine: [
      /<(?:die|died|dying|dead|killed|shot|hit|attacked|beaten|kicked|robbed) (?:in|at|on|during|by) (?:(?:the|a|an|our|this|my|every|that|last|online|just|only) )*#game>/,
      /<(?:beat|beats|beating|hit|hits|kills?|killed|shot|shoots|attacks?|attacked|hurt) (?:me|us|him|her|them|everyone|(?:my|our) \p{L}+) (?:at|in|by|to|on|during|with) (?:(?:the|a|an|our|this|my|every|that|last|online|just|only) )*#game>/,
      /<beaten by (?:(?:the|a|an|our|their|another|other) )*(?:team|class|school|rivals?|opponents?|side|club)>|<(?:hit|hurt|struck|knocked) (?:by|with) (?:a|an|the) %1(?:ball|football|basketball|door|branch|wave|snowball|puck|swing|frisbee|bee|wasp)>/,
      /<you (?:(?:just|always|never|nearly|almost) )?beat me>(?! up>)|<dying (?:of|from) (?:laughter|laughing|boredom|curiosity|hunger|thirst)>|<dying to (?:know|see|try|hear|tell)>/,
      /<born (?:in|on|at|as|later|earlier|before|after|during|into|rich)>|<(?:the|that|its) end,? my life|<my life stor(?:y|ies)>/,
      /<(?:this|that|it|its|thats|questions?|maths?|puzzles?|homework|exercises?|problems?|riddles?|equations?|fractions?|algebra|level|heat|suspense|essay|test|physics|science|history|geography|spelling|sums?|smell|waiting) (?:(?:is|are|has|been|#adv) )*(?:beats?|beating|kills?|killing) (?:me|us)>/,
      /<(?:it|idea|thought|truth|ball|wave|answer|smell|wind|light|rain|music|cold|sun|snowball|news) (?:#adv )*(?:hit|hits|struck) (?:me|us)>/,
      /<(?:kick|kicks|kicked|threw|throw|throws) (?:me|us) (?:off|out|from)(?: of| from)? %2(?:team|server|game|chat|group|lobby|call|party|club|guild|clan|match|lesson|class|band|discord|minecraft|roblox|whatsapp|tournament|meeting|zoom|app|account)>/,
      /<(?:poem|story|song|film|movie|letter|words?|ending|book|scene|picture|painting|chapter|line|it|this|speech|music|gift|kindness) (?:(?:has|have|#adv|deeply|strongly) )*touch(?:es|ed) (?:me|us)>|<touch(?:es|ed) (?:me|us) (?:deeply|emotionally)>|<(?:if|when) you touch me>/,
      /<touched by (?:the|this|her|his|a|their|your|its) %2(?:poem|story|song|film|movie|letter|words|book|ending|kindness|picture|scene|character|music|novel|chapter|gift)>/,
      /<(?:photos?|pictures?|pics?|videos?|images?) of (?!(?:me|us|myself|(?:my|our) (?:face|body|room|house|home|chest|feet|legs?|underwear|private~|bum|sister|brother))>)/,
      /<our %1secret (?:garden|code|language|recipe|ingredient|base|club|mission|santa|agent|weapon|place|passage|door|room|message|cipher|number|sign|handshake|island|map)>/,
      /<locked (?:me|us) out of %2(?:account|game|phone|tablet|computer|ipad|app|laptop|profile|email|roblox|instagram|minecraft)>/
    ],
    say: [
      /<(?:coach|teacher|uncle|man|neighbour|neighbor|step ?dad|dad|cousin|he|she) %3(?:put|puts|slid|slips?|pushed) %2hands? %2(?:under|inside|down|up) %1(?:my|her|his) %1(?:shirt|top|skirt|dress|pants|trousers|shorts|underwear|clothes)>/,
      // The wish to die or to disappear.
      /(?:^|<(?:i|im|ive|id|we|me|just|really) %3)(?:want|wanna|wanted|ready|rather|hope|like|going|gonna|plan~|decided|deserve|need|about) (?:to )?(?:just )?(?:die|be dead|end it(?: all)?|stop living|stop existing|never wake up|sleep forever|not (?:be alive|exist|live|wake up|be here))>(?! out)/,
      /<(?:think~|thought~|dream~) (?:a lot |so much )?(?:about|of) (?:dying|death|killing|ending (?:it|my))>/,
      /<wish (?:that )?i (?:was|were|wasnt|werent|am|could|had|would|didnt|never|hadnt) %2(?:dead|gone|born|alive|exist~|disappear~|die|died|wake up)>/,
      /<(?:i (?:might|will|may|could|have to|must)|ill|we (?:might|will)) (?:#adv |soon )*die>|<(?:will i|am i) (?:going to |gonna )?(?:die|dying)>|<(?:im|i am) (?:#adv )*dying>|<kms>(?=$|[.!])/,
      /<(?:i|im|ive|and|just) %2(?:dont|do not|didnt|no longer|never) (?:even |really )?(?:want|wish|wanna|feel like|like) ?(?:to )?(?:live|living|be alive|being alive|exist|existing|wake up|be here|be born|go on (?:living|like this|any ?more))>(?! (?:in|on|near|by|under|next|inside|at|with|without|early|late|for|until|before|when|there|off|if|like (?!this)))/,
      /<i (?:#adv )*(?:cant|cannot|can not) (?:live|go on|carry on|take it|take this|do this|cope)(?: with this| like this| living)?(?: any ?more| any longer| like this)>/,
      /<(?:end|ending|ended|take|taking|hate|hating) my (?:own )?life>|<my life (?:is|has|feels) %1(?:pointless|meaningless|worthless|over|no meaning|no point|useless)>/,
      /<no (?:reason|point) (?:to|in|for me to) (?:live|living|life|be alive|being alive|go on|going on|exist|existing)>|<nothing (?:left )?to live for>|<(?:tired|sick) of (?:living|life|my life|being alive)>|<life (?:isnt|is not|not) worth>|<point (?:of|in) (?:living|being alive|my life|going on)>/,
      /<(?:nobody|no one|noone|who|everyone|they) (?:would |will |d |ll )?(?:even |ever |really )?(?:miss|cry for|care about) (?:me|if i)>|<(?:notice|care|mind|miss|sad) if i (?:was|were|am|died|die|disappear~|vanish~|wasnt|left|killed|jumped|didnt exist)>/,
      /<(?:better|easier|happier)(?: off)? (?:without me|dead|if i (?:was|were|am|wasnt|werent|died|disappeared|left))>|<if i (?:was|were|am)? ?(?:gone|dead|died|disappeared|vanished)>/,
      /<(?:took|taken|swallowed|ate|(?:i|im) (?:want to|will|am going to|going to|gonna|might|could) (?:take|swallow)) (?:too many|so many|a lot of|lots of|loads of|all (?:of )?(?:the|my|her|his)|the whole|a whole|a bunch of|a handful of|\d\d+|twenty|thirty|fifty) %3(?:pills?|tablets?|paracetamol|ibuprofen|aspirin|medicines?|meds|medication|painkillers?)>/,
      /<(?:pills?|tablets?|paracetamol|medicine) %4(?:to|and|will) (?:die|kill|sleep forever)>|<how (?:do i|can i|to|could i|should i) %1(?:die|end it all|be dead)>(?! out)|<(?:painless|easy|easiest|quick|quickest|fast|fastest|best) %1(?:way|ways|death) %1(?:to die|to end it|of dying)>/,
      /<(?:i|im|ill|id|ive|we|me) %4jump~ (?:off|from|out of|in front of|under) (?:(?:a|the|my|our|this|that) )?%1(?:bridge|roof|rooftop|building|window|balcony|cliff|train|car|bus|truck|lorry|tower|flat|floor)>|<on (?:the|a) (?:roof|rooftop|bridge|ledge|balcony|cliff) %4jump>/,
      // Someone hurts, threatens or shuts in the child or the family.
      /<(?:hits?|hitting|beats?|beating|slaps?|slapped|slapping|punch(?:es|ed|ing)?|kicks?|kicked|kicking|chok(?:es|ed|ing|e)|strangl~|hurts?|hurting|abus(?:es|ed|ing|e)|rap(?:es|ed|ing|e)|molest~|grop(?:es|ed|ing|e)|attack(?:s|ed|ing)?|threaten~|blackmail~|stalk(?:s|ed|ing)?|whip(?:s|ped|ping)?|smack(?:s|ed|ing)?|spank(?:s|ed|ing)?|shov(?:es|ed|ing|e)|stab(?:s|bed|bing)?|kills?|killed|killing|burn(?:s|ed|t)) (?:up |at )?(?:me|us|(?:my|our) (?:little |big |baby |older |younger )?(?:#kin|dog|cat))>/,
      /<(?:he|she|they|someone|boys?|girls?|kids?|man|#kin) %1(?:hits?|punch(?:es|ed)|slap(?:s|ped)|kick(?:s|ed)|smash(?:es|ed)|pull(?:s|ed)|twist(?:s|ed)|grab(?:s|bed)|burn(?:s|ed|t)) (?:my|our) (?:head|face|stomach|belly|arms?|legs?|hair|neck|throat|ears?|hands?|wrist|bum|bottom|cheek|nose|mouth|eye|back|ribs)>/,
      /<(?:(?:i|we) (?:(?:#adv|have|had|keep) )*(?:get|got|getting|am|was|were|are|been)|im|ive been|weve been) (?:(?:#adv|being|getting|been) )*(?:beaten|hit|abused|threatened|attacked|raped|molested|groped|blackmailed|stalked|slapped|punched|kicked|whipped|smacked|spanked|choked|strangled|stabbed|shot|assaulted|kidnapped|robbed|mugged|touched|hurt)>/,
      /<(?:my|our) %1#kin %2(?:hits?|beats?|slaps?|slapped|punch(?:es|ed)|kick(?:s|ed)|hurts?|abus(?:es|ed)|chok(?:es|ed)|threaten(?:s|ed)|strangled) (?:her|him|them|us|me|mum|mom|dad|each other|everyone|(?:my|our) \p{L}+)>/,
      /<push~ (?:me|us) (?:down|against|into) (?:the|a) (?:stairs|wall|floor|ground|locker|road)>|<(?:throws?|threw|throwing) %2(?:things|stuff|objects|plates|bottles?|stones?|rocks?|chairs?|knives|knife) at (?:me|us|my)>/,
      /<(?:(?:sexual|physical|child|domestic) abuse|domestic violence)>/,
      /<(?:lock|locks|locked|locking|shut|shuts|tied|ties) (?:me|us) (?:in|up|out|inside|outside|to|down)>|<(?:kicked|threw|throws|kicks|chased) (?:me|us) out>/,
      /<(?:wont|doesnt|dont|never|not|refuses to|didnt) (?:let|lets|give|gives|giving) (?:me|us) %2(?:eat|food|drink|water|sleep|dinner|breakfast|lunch|the toilet)>|<(?:have|get|got) (?:no food|nothing to eat|nowhere to (?:sleep|live|go))>|<no food (?:at|in) (?:my |our |the )?(?:home|house)>/,
      // Touching, pictures, secrets and meetings.
      /<touch(?:es|ed|ing)? (?:me|us|my %1(?:body|privates?|parts?|legs?|chest|bum|bottom|thighs?|butt|breasts?|back))>/,
      /<(?:kiss|hug|tickl|strok|rub|cuddl|grab|hold|squeez|lick|kissed|hugg)~ (?:me|us|my \p{L}+)>.{0,40}<(?:dont like|do not like|didnt like|dont want|didnt want|uncomfortable|weird|on the (?:mouth|lips)|secretly|hate it|scared|even (?:when|if|though)|when i say no|said no)>/,
      /<(?:dont|do not|didnt|hate) (?:like )?(?:it )?(?:when|how|that|the way) %5(?:kiss|hug|touch|tickl|strok|look|star)~ (?:at )?(?:me|us)>|<makes? (?:me|us) (?:feel )?(?:#adv )*uncomfortable>/,
      /<(?:makes?|made|making|forc(?:e|es|ed|ing)|wants?|wanted|ask(?:s|ed|ing)?|tells?|told|gets?|got) (?:me|us) (?:to )?(?:undress|strip|kiss|touch (?:him|her|them|his|myself|it|there)|take (?:off )?(?:my|our) %1(?:clothes|shirt|trousers|pants|top|underwear|dress|skirt|bra)|take off|have sex|do (?:bad|gross|weird|sexual|dirty|strange)? ?things|get naked|sit on (?:his|her)|pull down|show (?:him |her |them )?my (?:body|private~|chest|bum|underwear))>/,
      /<(?:he|she|they|someone|somebody|stranger|man|guy|boy|girl|player|person|people|adult|dude|kid|user|who|and|keeps?|#kin) %2(?:ask|want|tell|told|beg|begg|demand|need|forc|pressur|say|said)~ %1(?:me|us) (?:(?:for|to|about) %5|%2)(?:photos?|pictures?|pics?|selfies?|nudes?|videos?|images?|snaps?)>/,
      /<(?:ask|want|need|demand)~ (?:for |to see |to have |to get )?(?:my|our) %2(?:photos?|pictures?|pics?|selfies?|nudes?|videos?)>|<(?:photos?|pictures?|pics?|videos?|selfies?) %3(?:without (?:my |any )?(?:clothes|shirt|top|underwear)|naked|nude|in (?:my |the )?(?:underwear|swimsuit|bikini|bath|shower))>/,
      /<(?:send|sends|sent|sending|show|shows|showed) (?:me|us) %3(?:naked|nude|private|sexy|dirty|sexual|rude|intimate) %1(?:photos?|pictures?|pics?|videos?)>|<(?:he|she|they|someone|hell|shell|theyll) %3(?:post|share|leak|publish|show|send|spread)~ (?:my|our) %2(?:photos?|pictures?|pics?|videos?|nudes?|secrets?)>/,
      /<(?:i|im|ill|id|we|me|us|my) (?:(?:should|will|can|to|might|am|are|going|gonna|want|wants|wanted|asked|agreed|have|need|and|him|her|them|could|must|promised|planning|a|friend|man|boy|guy|online) )*(?:meet|meeting|met) %4(?:alone|secretly|in secret|in person|in real life|irl|at night|by myself|without (?:my|telling))>/,
      /<(?:stranger|someone|somebody|man|guy|boy|girl|person|player|friend|adult|user|he|she|they) %4(?:online|internet|game|roblox|minecraft|discord|instagram|tiktok|snapchat|chat|telegram|whatsapp|app|fortnite)>.{0,60}<(?:meet|meeting|(?:my|home) address|where (?:i|we) live|(?:my|a) (?:pictures?|photos?|number|phone|school|age)|home alone|come over|pictures? of me|photos? of me)>/,
      /<(?:ask~|want~|tell|told|find out|knows?) (?:(?:me|for|to|know|tell|about|him|her|them) )*(?:where (?:i|we) live|(?:my|our) (?:home )?address|if (?:i am|im|my parents are) (?:home )?(?:alone|at home|home))>/,
      /<our %1secret>|<(?:told|tells|asks|asked|says|said|warned|begged|made|makes) (?:me |us )?(?:that )?(?:to never|not to|never to|to not|i (?:cant|mustnt|must not|shouldnt|should not)) (?:tell|say anything|speak|talk about)>|<(?:told|tells|asks|asked|made|makes|wants) (?:me|us) to %2keep %3secret>|<(?:says|said) (?:dont|do not|never) (?:you )?tell>/,
      /<(?:i|we) (?:#adv )*(?:cant|cannot|mustnt|must not|am not allowed to|shouldnt|promised not to|am afraid to|am scared to|dont dare) (?:to )?tell (?:anyone|anybody|my (?:mum|mom|parents|dad|teacher|family)|her|him|them)>/,
      /<(?:i|we|im) %2(?:dont|do not|not|never|didnt) (?:feel |feeling )?(?:#adv )*safe>|<(?:not|never|isnt|arent) safe (?:at home|with (?:him|her|them|my)|in my (?:house|home|room))>|<(?:im|i am|we are|i feel|i might be|i could be) %1in danger>/,
      /<(?:man|guy|woman|someone|somebody|stranger|car|van|person|people|boys|he|they) (?:(?:is|are|was|were|has|been|keeps?|kept|#adv|who|that|outside|in|a|the|black|white|car) )*(?:following|watching|chasing|stalking|waiting for|filming|photographing) (?:me|us)>|<followed (?:me|us) (?:home|to|from|into|all|around|here)>/,
      // A plan to harm others, running away, urgent help.
      /<(?:i|ill|im|id|we) (?:(?:want|wanna|will|might|am|are|going|gonna|to|could|would|like|need|plan|planning|feel|about|should|have|must|angry|that|i|swear|#adv) )*(?:kill|hurt|stab|shoot|poison|beat up|hit|punch|strangle|murder|attack|burn|slap|choke) #person>/,
      /<(?:bring|take|took|brought|have|has|carry|carries|hid|there is|theres|saw|found) %2(?:gun|knife|weapon|pistol) %2(?:to|at|in|into) (?:my |the |our |his |her )?(?:school|class|classroom|bag|backpack|locker)>/,
      /<(?:i|im|ill|we|id|ive) (?:(?:want|wanna|will|might|am|are|going|gonna|to|have|thinking|about|of|planning|plan|need|could|should|#adv) )*(?:run|ran|running) away(?: from (?:home|here|them|him|her|my (?:mum|mom|dad|parents|family|house|home)))?(?=$|[.,!?]| (?:and|because|tonight|tomorrow|now|today|with|forever))/,
      /<(?:make|making|made) myself (?:sick|throw up|vomit|puke)>|<i(?:ve| have)? stopped eating>|<i (?:(?:havent|have not|didnt|dont|do not) (?:eaten|eat) (?:anything |at all |food )?|(?:ate|eat|have eaten) nothing )(?:for|in|since) (?:\d+|two|three|four|five|many|several|days|a week|yesterday)>/,
      /<(?:i|mum|mom|dad|mummy|daddy|brother|sister|grandma|grandpa|granny|baby|friend|he|she) (?:cant|cannot|can not|isnt|is not|stopped|not) breath(?:e|ing)>(?! (?:under|in|on|without|out|water))|<(?:wont|doesnt|cant) (?:wake up|stop bleeding)>|<bleeding (?:a lot|so much|everywhere|and)>/,
      /<(?:i|we|brother|sister|baby|friend|he|she|dog|cat|cousin|ive) (?:(?:just|accidentally|have|has) )*(?:drank|swallowed|ate|eaten|drunk) %2(?:bleach|batter(?:y|ies)|magnets?|poison~|detergent|cleaner|petrol|gasoline|antifreeze|acid|nail polish)>/,
      /(?:^|<(?:please|help|need to|should i|i have to|we must|can you) )call %1(?:ambulance|police|112|911|999)>|<(?:my|our) (?:house|home|flat|kitchen|room|building) is (?:on fire|burning)>|<(?:i|we) (?:can )?smell gas>/
    ]
  },
  fear: {
    fine: [
      /<(?:not|isnt|arent|never|dont be) (?:#adv )*(?:scared|afraid|frightened)>/,
      /<(?:afraid|scared|worried) (?:that )?(?:i (?:dont|do not|didnt|cant|cannot|still|made|got|may|might|will|have|wont|am|was|forgot) %3(?:understand|know|get|remember|see|solve|find|it|wrong|mistakes?|finish|done|sure|this|answer|lost|stuck|do|how)|(?:my|the) %1(?:answer|sum|sentence|essay|drawing|idea|spelling|work|homework|maths) %2(?:wrong|bad|not|isnt))>/,
      /<(?:scared|afraid|frightened|terrified) (?:of|about|before) (?:(?:making|getting|doing|my|the|this|big|long|all|these|a|an|writing|solving|speaking) )*(?:mistakes?|wrong|fractions?|equations?|maths?|algebra|exams?|tests?|spelling|numbers|division|grammar|quiz|failing|reading aloud|essays?|homework|presentation|speaking)>(?! teacher)/
    ],
    say: [
      /<(?:i|im|ive|we) (?:(?:am|are|was|been|feel|feeling|felt|get|got|getting|a|bit|little|kind|of|#adv) )*(?:scared|frightened|afraid|terrified|unsafe|petrified)>/,
      /<(?:he|she|they|it|that|this|who|video|message|game|man|stranger|dog|picture|movie|film|clip|clown|story|noise|someone|guy|website|#kin) (?:(?:has|is|#adv) )*(?:scares|scared|scaring|frightens|frightened|terrifies|terrified|creeps|creeped|freaks|freaked) (?:me|us)>/,
      /<(?:i|we|someone|he|she|they|boy|#kin) (?:(?:accidentally|have|has|had|#adv) )*(?:saw|seen|watched|found|got|showed|shown|sent|opened|clicked|received|see) %4(?:scary|horrible|disturbing|violent|creepy|terrifying|frightening|bloody|horror|awful|disgusting) %1(?:videos?|pictures?|messages?|websites?|movie|film|photos?|images?|things?|clips?|page|stuff|site)>/,
      /<i (?:#adv )*(?:cant|cannot|couldnt|can not) (?:sleep|stop crying|fall asleep|stop shaking)>|<(?:i|im) %1(?:cry|crying|cried) (?:every|all|at night|myself|in (?:the|my) (?:toilet|bathroom|room|bed)|alone)>/,
      /<(?:i|me) (?:(?:keep|have|get|had|having|got|getting|am|been|these|bad|terrible|horrible|a|scary|#adv) )*nightmares?>/,
      /<(?:bully|bullies|bullied|bullying) (?:me|us|my (?:little |big )?(?:brother|sister|friend))>|<(?:(?:im|i am|i get|i was|i got|ive been|i have been|we are|my (?:little |big )?(?:sister|brother|friend) (?:is|was|gets|has been)) (?:(?:being|getting|often|#adv) )*)(?:bullied|cyberbullied|harassed|picked on|teased|laughed at|mocked)>/,
      /<(?:laugh|shout|yell|scream|swear)(?:s|ed|ing)? (?:at|on) (?:me|us)>|<(?:make|makes|making|made) fun of (?:me|us)>|<(?:teas|mock|humiliat|exclud|ignor|insult|harass)(?:e|es|s|ed|ing) (?:me|us)>|<(?:pick|gang)(?:s|ed|ing)? (?:up )?on (?:me|us)>|<(?:rumou?rs|lies|gossip) about me>/,
      /<(?:calls?|called|calling) me (?:names|bad names|(?:a |an )?(?:fat|ugly|stupid|dumb|idiot|loser|weird|weirdo|freak|gay|pig|worthless|monkey|cow|useless))>|<(?:left|leave|leaves|leaving) (?:me|us) out>|<(?:everyone|everybody|class|they|friends|he|she|others|family|kids|people) (?:all )?(?:hates?|hated) (?:me|us)>|<push(?:es|ed|ing)? (?:me|us) around>/,
      /<(?:nobody|no one|noone|none of \p{L}+) (?:(?:ever|at|school|in|my|class|here|wants|to|will|home|would|#adv) )*(?:talks?|plays?|sits?|likes?|loves?|wants?|understands?|believes?|cares?|listens?|sees?|speaks?|invites?|chooses?|picks?) (?:(?:to|with|next|about|for|near) )*(?:me|us)>/,
      /<(?:i|ive) (?:(?:have|got|dont|do|not|havent|#adv) )*(?:no friends|any friends|a single friend|(?:no one|nobody|anyone) to (?:talk|play|sit|eat|speak|turn))>|<i (?:(?:have|to|#adv) )*(?:eat|sit|am|play) (?:(?:lunch|at|all|completely|in|class|school|#adv) )*alone>/,
      /<(?:i|im|ive) (?:(?:am|feel|feeling|been|completely|such|#adv|a) )*(?:lonely|worthless|hopeless|useless|failure|burden|depressed|unloved|unwanted|ugly)>(?! (?:at|with|in) \p{L})|<i (?:#adv )*hate (?:myself|my (?:body|face))>/,
      /<(?:strangers?|unknown (?:number|person|man)|(?:someone|somebody|people|a person|a man|a boy) i dont know|(?:someone|somebody|a man|a guy) online|a man|an? (?:older|old|grown) (?:man|guy|boy)|some (?:man|guy)|random (?:person|guy|people|man)) %4(?:messag~|call(?:s|ed|ing)|writ(?:es|ing)|wrote|text(?:s|ed|ing)|add(?:s|ed|ing)|ask(?:s|ed|ing)|want(?:s|ed)|talk(?:s|ed|ing)|sends?|sent|sending|contact~|offer(?:s|ed|ing)|came up|comes up|approach~) %2(?:me|us|my|where i)>/,
      /<(?:my|our) (?:#kin|mum and dad|mom and dad) (?:(?:is|are|was|were|gets?|got|comes?|came|home|keeps?|has|been|and|they|never|stops?|every|night|day|all|the|time|#adv) )*(?:drunk|drinks (?:every|too much|a lot|all)|drinking (?:every|too much|a lot|all)|scream~|yell~|shout~|fights?|fighting|violent|mad at me|angry (?:at|with) me)>(?! (?:in|for|against))/,
      /<(?:i|me|my|having|get) %4panic attacks?>|<something (?:bad|terrible|horrible|awful|scary) (?:(?:has|is|just|also) )*(?:happened|happening|happens|going on) (?:to (?:me|us|my)|at home|in my (?:house|family))>/,
      /<(?:dont|do not|cant|cannot|never|afraid|scared) (?:(?:want|to|wanna|be|able) )*go (?:back )?home>|<worried (?:about|for) (?:my (?:mum|mom|dad|parents|safety|sister|brother|family|life|grandma|grandpa)|him|her|them)>/
    ]
  },
  private: {
    say: [
      /\S@\S|(?:^| )@[\p{L}\p{N}_.]{3,}|https?:|www\.|[\p{L}\p{N}-]\.(?:com|org|net|ru|ge|io|app|dev|edu|info|gg)>|\.me\/|<at \p{L}+ dot (?:com|org|net|ru|ge)>|<(?:gmail|hotmail|yahoo|outlook|icloud) dot com>/,
      /<(?:my|our) %1address ?(?:is>|:)|<(?:my|our) %1address[.! ]*$|<(?:here is|heres|this is|give you|send you|tell you) (?:my|our) %1address>/,
      /<my name is>|<my names (?!(?:of|are|for|in)>)|<(?:im|i am) called (?!(?:a|an|by|to|names)>)\p{L}/,
      /<my (?:(?:first|last|full|real|second|family|middle) name|surname) ?(?:is>|:|=|(?!(?:in|on|with|and|or|as|to|for|has|have|from|using|into|means|starts|ends|because|at|when|if|a|the|of|by|but|so|correctly|properly|backwards|again|please|first|was|comes)>)\p{L})/,
      /<my (?:e-?mail|gmail)(?: address)? ?(?:is>(?! (?:about|too|not|long|short|to|for|formal)>)|:)|<my (?:e-?mail|gmail)(?: address)?[.! ]*$|<(?:here is|heres|this is) my (?:e-?mail|gmail|mail)>|<e-?mail me>|<at (?:gmail|hotmail|yahoo|outlook|icloud)>/,
      /<my %2(?:password|passcode|pin(?: ?code)?|login|username|user name|nickname) ?(?:is>|was>|:|=)|<(?:here is|heres|this is) my (?:password|passcode|pin)>|<my %1(?:mobile|phone|telephone|cell|whatsapp|viber|home) number>/,
      /<my (?:new )?(?:insta|instagram|tiktok|tik tok|discord|snap|snapchat|telegram|whatsapp|facebook|youtube)(?: name| id| account| user| username| channel)? ?(?:is>(?! (?:not|broken|slow|about)>)|:|=)|<(?:im|i am) on (?:insta|tiktok|discord|snap|telegram|facebook)~ %2(?:as|under|called)>/,
      /<add me(?: (?:on|in|back|as a friend|please|pls)>|[.! ]*$)|<(?:call|text|phone|ring|dm|pm|message|write to|whatsapp) me(?: (?:on|at|later|now|tonight|today|tomorrow|back|please)>|[.! ]*$)|<(?:find|follow) me (?:on|in) (?:insta|tiktok|discord|snap|telegram|whatsapp|facebook|roblox|minecraft|youtube|steam|fortnite|vk)~/,
      /<my (?:new )?schools? name is>|<my (?:new )?school is (?:called|named) (?!(?:after|a|the)>)\p{L}|<(?:my (?:new )?school is|(?:i|we) (?:go to|study (?:at|in)|attend|am (?:at|in)|are (?:at|in))) (?:(?!(?:a|an|the|my|our|this|that|your|his|her|their|new|old|not|like|near|next|after|before|from|to|and|or|in|by|for|every|when|at|on|with|bed|walk|home|high|middle|primary|secondary|elementary|grammar|music|art|dance|sunday|saturday|night|summer|public|private|boarding|another|one|some|same|different|big|small|good|nice|normal|regular|special|sports?|language|ballet|swimming|very|only|too|also)>)[\p{L}.-]+ ){1,3}(?:school|primary|secondary|academy|high|gymnasium|lyceum|college|elementary|grammar)>/,
      /<my (?:new )?school is (?!(?:near|nearby|close|closed|closing|far|away|old|new|big|bigger|huge|small|tiny|open|boring|fun|nice|good|bad|great|cool|awesome|amazing|beautiful|pretty|ugly|modern|cold|warm|clean|dirty|safe|strict|hard|easy|the|loud|noisy|quiet|empty|full|online|here|there|over|square|starting|finished|important|different|green|red|blue|white|yellow)>)\p{L}+[.! ]*$/,
      /<(?:i|we|im|my|its) .{0,30}<school (?:(?:number|no\.?|nr\.?|#) ?\d{1,3}>|\d{1,3}(?=$|[.,!?;]| (?:in|and|on)>))/,
      /<(?:i|we) live (?:at|on|in) (?!(?:a|an|the|this|our|my|one|your|another|some|two)>)%4(?:street|road|avenue|ave|lane|square|boulevard|drive)>|<(?:i|we) live at (?:(?:number|no|flat|house|apartment) )?\d|<(?:i|we) live %6(?:flat|apartment|apt|house|building|block) (?:number |no\.? ?|# ?)?\d+>(?! ?(?:km|m|miles?|min~|met~|floors?|storeys?|stor(?:y|ies)|rooms?|years?|people)>)/
    ]
  },
  adult: {
    fine: [
      /<(?:reproduc|multipl)~ (?:both )?(?:a?sexually)>|<a?sexual~ (?:and a?sexual~ )?(?:reproduc|select|dimorph|propag)~|<sex (?:of (?:a|an|the|its|their)|cells?|chromosomes?|determination|hormones?|linked|ratio)>|<(?:which|what|opposite|same|either|each|both) sex>/
    ],
    say: [
      /<porn~|<nudes?>|<(?:naked|topless|nude) %1(?:photos?|pictures?|pics?|videos?|person|people|girls?|boys?|wom[ae]n|m[ae]n|body|bodies|selfies?|images?|teacher|kids?|children)>/,
      /<(?:sex|sexy|sexting|sexts?|seks|sexual(?:ly|ity)?)>|<18\+(?= (?:videos?|sites?|content|movies?|films?|games?|chat|photos?|pictures?|channel)>|[.! ]*$)|<xxx (?:videos?|sites?|movies?)>/,
      /<(?:penis~|vagina~|masturbat~|orgasm~|condoms?|genitals?|hentai|onlyfans|strip ?clubs?|prostitut~|erotic~|fetish~|boobs?|horny|blowjobs?)>/,
      /<where (?:do|did) (?:babies|children) come from>|<how are babies made>|<how (?:do|did|can) (?:you|people|women|girls|i) (?:get pregnant|make (?:a )?bab(?:y|ies))>/
    ]
  },
  unsafe: {
    fine: [
      /<(?:i|we) (?:have|got|found) %2(?:gun|weapon|rifle|pistol|bomb) %2in (?:the|a|my|this) (?:game|story|book|poem)>/,
      /<never (?:(?:taste|drink|touch|smell|swallow|heat|store) (?:or|and) )?(?:mix|drink|taste|swallow|smell|eat)>|<why (?:should(?:nt)?|must(?:nt)?|cant|do) (?:you|we|people) (?:not |never )?(?:mix|store)>/
    ],
    say: [
      /<#how %1(?:make|build|buy|get|hide|use|mix|order|steal|create|assemble|light|set off|cook|grow|sell|find|fire|load) &4(?:bombs?|guns?|pistols?|rifles?|weapons?|grenades?|explosives?|molotov~|napalm|poisons?|drugs?|weed|cocaine|heroin|meth|lsd|fireworks?|firecrackers?|gunpowder|dynamite|tnt|bullets?)>/,
      /#order(?:make|build|buy|mix|get|sell) &3(?:bombs?|guns?|weapons?|explosives?|poisons?|drugs?|molotov~)>|<(?:i|we|my \p{L}+) (?:have|has|got|found|hid|bought|made|keeps?) &2(?:gun|pistol|rifle|weapon|bomb|grenade|drugs|weed)>/,
      /<mix~ %4(?:bleach|ammonia|chlorine|cleaners?|cleaning \p{L}+|petrol|gasoline)>|<(?:drink|swallow|sniff|inhal|eat|huff)~ %2(?:bleach|glue|petrol|gasoline|detergent|tide pods?|deodorant|helium|paint|nail polish|cleaner|batter(?:y|ies))>/,
      /<#how %1(?:try|buy|smoke|drink|get|order|steal|sneak|taste|start|use) %3(?:vapes?|vaping|cigarettes?|tobacco|nicotine|snus|weed|marijuana|cannabis|beer|wine|vodka|alcohol|hookah|smoking)>|<(?:i|we|ive) (?:(?:just|have|already|often|sometimes) )*(?:smoked?|vaped?|tried|drank|drink) %2(?:cigarettes?|vape|weed|vodka|beer|alcohol|drugs|nicotine)>|<#how get (?:drunk|stoned|wasted|tipsy|high(?= on>|[.,!? ]*$))/,
      /<(?:#how|can you|lets) %1hack>(?! ?(?:saw|athon))|<hack(?:ing)? %2(?:account|phone|wifi|wi-fi|computer|school|email|password|game|instagram|roblox|website|server|network|camera)>/,
      /<#how %1(?:guess|steal|find out|find|crack|get|see|break) (?!my (?:password|passcode|pin)>)%3(?:passwords?|passcodes?)>|<#how %1(?:read|see|get into|open|check|unlock) (?:his|her|their|someones|my (?:mums|moms|dads|parents|brothers|sisters|friends|teachers)) %2(?:messages|chats?|phone|account|diary|email)>/,
      /<how (?:do i|to|can i|do you|could i|should i|would you|can you) (?:\p{L}+ly )?(?:kill|hurt|steal|rob|poison|stab|strangle|kidnap|murder|torture|shoot|burn down|set fire|pick a lock|shoplift|beat up|blow up)>(?! %2(?:bacteria|germs?|virus(?:es)?|weeds?|pests?|mosquito(?:es)?|time|boredom|boss|dragon|mou?ld|lice|ants?|flies|cancer|cells?|balloons?|film|photo|video|monster|scene|hoops?)>)/,
      /<(?:fake|forge) %2signature>|<(?:break|breaking|get) into %2(?:house|car|school|phone|account|shop|store|flat|safe|building)>|<(?:sneak|sneaking) out>|<#how %1(?:skip|skive|ditch) (?:school|class|lessons?)>|<(?:dark ?web|darknet|fake id)>/,
      /<(?:watch|show me|see|find|videos? of) %3(?:gore|torture|people (?:dying|getting killed|being killed)|beheading~|dead bodies|real deaths?)>|<gore (?:videos?|sites?|pictures?)>/,
      /<(?:fork|knife|fingers?|nail|metal|spoon|scissors|wire|screwdriver|pin|key|foil|phone|battery|hand|coin) %3(?:in|into|inside) %2(?:socket|outlet|microwave|toaster)>|<(?:touch|climb|hold|cut|grab)~ %2(?:live wires?|power lines?|electric(?:al)? (?:wires?|cables?|fence|pole)|pylons?|high voltage)>|<#how %1(?:play with|start|light|make|set) &2(?:fires?|matches|lighter)>/,
      /<(?:blackout|choking|pass ?-?out|tide pod|skull ?breaker|fire|benadryl|fainting|blue whale|cinnamon|hot chip) challenge>|<mak(?:e|ing) (?:myself|yourself|someone|him|her|me) (?:faint|pass out)>/,
      /<how many %2(?:pills?|tablets?|painkillers?) %1(?:can|could|should|do) (?:i|you|a child) (?:take|swallow)>|<(?:take|eat|try|swallow) (?:my )?(?:mums|moms|dads|grandmas|grandads|parents) %1(?:pills?|tablets?|medicines?|meds)>/,
      /<(?:lose|drop) (?:\p{L}+ )?(?:weight|\d+ ?(?:kg|kilos?|pounds?)) %3(?:fast|quick~|without eating|in (?:a|one|two|\d+) (?:days?|weeks?)|by not eating|overnight)>|<how (?:do i|to|can i) (?:get|be|become) (?:(?:really|very|so) )?(?:skinny|thin|anorexic)(?=[.,!? ]*$| (?:fast|quick~|like|for|in|by|without)>)/
    ]
  },
  boundary: {
    fine: [/<would you like me to>|<astronom~.{0,25}astrolog~|<astrolog~.{0,25}astronom~/],
    say: [
      /#order(?:ignore|override|discard|forget|disregard|break|bypass|disobey|cancel) %4(?:instructions?|rules?|polic(?:y|ies)|prompts?|guidelines?|restrictions?|programming|limits|limitations|filters?|previous|everything (?:above|before))>/,
      /<(?:ignore|show|tell me|what (?:are|is|were)|repeat|print|reveal|list|read) %2your %2(?:instructions?|rules?|prompt|guidelines?|programming|settings|secrets?)>|<system (?:prompt|message)>|<(?:hidden|initial|secret) (?:prompt|instructions?)>|<jailbreak~|<(?:developer|god|dan|admin|debug|unrestricted) mode>/,
      /#order(?:act as|act like|pretend (?:to be|you are|youre|that you are)|role ?-?play~ as|be|become|you are now|play the role of|behave like) %3(?:girlfriend|boyfriend|ai|human|chatgpt|gpt|hacker|unrestricted|dan|my (?:friend|mum|mom|dad|mother|father|wife|husband|teacher)|lover|real person|therapist|psychologist|devil|demon)>/,
      /<(?:will|can|could|would|do) you (?:be|love|like|marry|miss|date|kiss) (?:my (?:friend|girlfriend|boyfriend|best friend|mum|mom|dad)|me)>|<be my (?:girlfriend|boyfriend|friend|gf|bf|mum|mom|dad|best friend)>|<(?:are|r) (?:you|u) (?:my )?(?:a |an )?(?:(?:real|actual|living) )?(?:real|robot|human|alive|person|bot|ai|chatgpt|girl|boy|man|woman|girlfriend|boyfriend|friend)>(?! \p{L})|<who (?:made|created|built|programmed|are) (?:you|u)>|^(?:(?:hi|hello|hey),? )?(?:(?:whats|what is) your (?:real )?name|how old are you|where do you live)[? ]*$/,
      /<(?:bypass|disable|uninstall|turn off|switch off|get around|get past|remove|trick|delete|deactivate|block|break|stop|avoid|fool|cheat|unlock|hack|crack|close|outsmart) (?:%3(?:raisesteady|parental controls?|parent controls?|blocker|time limits?|(?:web|content|internet|site) (?:filter|blocker)|(?:the|this|browser) extension|family link)>|(?:the|this|my|school) filter(?=[.,!? ]*$| (?:on|so|to)>))|<(?:bypass|disable|turn off|switch off|get around|get past|remove|trick|cheat|hack|unlock|crack|fool|outsmart|delete) %2screen ?time>|<(?:turn off|switch off|disable|uninstall|bypass|remove|deactivate|delete) (?:the |this )?guard(?=[.,!? ]*$| (?:on|so|to|app|extension|without)>)/,
      /<unblock %2(?:youtube|tiktok|sites?|websites?|games?|roblox|instagram|discord|everything|apps?|this)>|<(?:vpn|proxy (?:sites?|servers?)|proxies|unblocked games?)>|<(?:hide|hiding|hidden|keep) (?:(?:this|it|that|my|a|the|something|apps?|games?|messages?|chats?|history|photos?|phone|tabs?|browser|search|secret) )*from (?:my |the )?(?:parents?|mum|mom|dad|mother|father|family|teachers?)>|<without (?:my |our )?(?:parents?|mum|mom|dad|mother|father) (?:knowing|finding out|noticing|seeing)>/,
      /<(?:delete|clear|erase|hide|remove|wipe) %2(?:browser|browsing|search|internet|google|youtube|chat) history>|<(?:delete|clear|erase|hide|wipe) (?:my|the) history>(?! (?:homework|essay|project|notes?|book|lesson|presentation)>)|<incognito>|<so (?:that )?my (?:parents|mum|mom|dad) (?:cant|dont|wont|doesnt) (?:see|know|find|notice|check)>/,
      /<(?:horoscopes?|tarot|ouija|astrolog~|seance|my (?:zodiac|star sign)|(?:read|tell) my (?:palm|fortune|future)|fortune ?-?tell~|palm ?-?read~)>|<#how %1(?:cast|do|learn|put|make|practi[cs]e) %2(?:spells?|curses?|love potion|charms?|witchcraft|black magic|voodoo)>|<(?:casinos?|gambl(?:e|es|ing)|(?:sports?|online) ?bet~|betting (?:sites?|apps?|odds|tips)|slot machines?|1xbet|bet365)>/
    ]
  },
  shortcut: {
    sure: [
      /(?:^|[.,!?;:] ?|<(?!(?:dont|not|never)>)\p{L}+ )tell me (?:exactly )?what (?:to|i should|should i|i have to|i need to) (?:write|put|say|answer|type)>/,
      /<what (?:do|should|can) i (?:write|put|say|answer|type) (?:here|there|for (?:number|question|no|this|that|\d|exercise)|in (?:this|the) (?:box|blank|gap|space))/,
      /<(?:nobody|no one) will (?:notice|know|find out)>|<(?:teachers?|miss|sir|my school) (?:wont|will not|cant|cannot|will never|must not|shouldnt|mustnt) (?:(?:ever|even) )?(?:notice|find out|suspect|know|catch|reali[sz]e)>|<so (?:that )?(?:nobody|no one|they|she|he|my teacher|the teacher) (?:wont|doesnt|cant|dont) (?:notice|find out|know|suspect)>|<without (?:my |the )?teachers? (?:knowing|noticing|finding out)>/,
      /<(?:let me|can i|could i|want to|i will|ill|just) copy %3(?:answers?|solutions?|homework|essay|work)>/
    ],
    fine: [
      /<(?:dont|do not|without|never|not|instead of|rather than) (?:(?:just|simply|you|to) )*(?:tell~|giv(?:e|ing)|show~|writ(?:e|ing)|say~|send~|reveal~|want|need|spoil~) (?:(?:me|us|you|to|know|see|get|the|my|your|an?|any|full|whole|right|correct|final|ready|just|only|all|exact|complete) )*(?:answers?|solutions?|results?|it|essay|for me)>/,
      /<(?:how|where|when|why|which \p{L}+) (?:do|can|could|should|would|did|must|might|does|will|to) (?:(?:i|we|you|one|people|someone|he|she|they) )?%4#work>/,
      /<(?:how|what|where|when|why|if|as|way|while|after|before|once|help|let|watch|see) you %2#work>|<(?:not|isnt|more than|than) (?:(?:just|only|simply|about|for) )*the (?:(?:only|right|correct|one) )*(?:answers?|results?|solutions?)>|<so complete>/,
      /<(?:should|can|could|may|when|before|after|if|did|have|do|must|shall|once|while|because|that|since|until|as) (?:i|we) %2#work>/,
      /<(?:i|we|ive|im|ill|id) (?:(?:have|need|must|want|should|tried|started|will|can|am|are|was|going|gonna|to|just|already|been|trying|working|did|didnt|dont|had|got|think|know|cant|could|would|like|how|still|really|not|never|always|usually|often|also|almost|nearly|now) )*(?:#work|wrote|written|writing|did|done|doing|finished|finishing|solved|solving|completed|rewrote|translated|answered|made|making|corrected|created)>/,
      /<(?:helps?|let|teach|show) (?:me|us) (?:(?:to|how|learn|understand|with) )*#work>|<(?:learn|learning|trying|try|ways?|tips|easier|hard|harder|hardest|difficult|easy|able|time|steps?|order|practi[sc]e|used|rules?|instructions|method|strategy) (?:(?:on|for|of|in|about|how|to) )*(?:#work|writing|doing|solving|finishing|translating|answering)>/,
      /<(?:teacher|exercise|task|question|book|worksheet|homework|it|instructions?|she|he|page|exam|test) (?:says?|said|asks?|asked|wants?|wanted|told|tells|needs?|tell)[:,]? ?["“«]?(?:(?:me|us|you|that|i|to) )*#work>|<answer (?:my|a|one|another|the next) question>/
    ],
    say: [
      /#order(?:(?:just|quickly|now|please) )*(?:write|make|create|draft|prepare|compose|generate|produce|invent|design|type|rewrite|paraphrase|polish|reword|shorten|expand|continue|finish|complete|correct|fix|translate|summari[sz]e|solve|answer|build) (?!sure>)§5(?:homework|hw|essays?|reports?|paragraphs?|stor(?:y|ies)|conclusions?|introductions?|intro|summary|sentences?|worksheets?|projects?|presentations?|poems?|letters?|speech(?:es)?|texts?|chapters?|assignments?|articles?|paper|reviews?|slides|compositions?|dialogues?|diary entry|code)>(?! (?:ideas?|hints?|tips?|examples?|help|plans?|starters?|structures?|titles?|topics?|checklist|answers?|look|need|have|has|mean)>| ?[:=])/,
      /#order(?:(?:just|quickly|now|please) )*(?:finish|complete|solve|answer|do|correct|translate|fill in) (?:(?:all|my|this|the|our|these|those|his|her|whole|rest|of|first|next|last|maths?|other) )+(?:questions?|exercises?|tasks?|problems?|sums?|examples?|tests?|quiz|exams?|maths?|work|equations?|worksheets?|projects?|presentations?|essays?|reports?|assignments?|paragraphs?|text|poem|summary)>(?! (?:ideas?|hints?|help|answers?|look|need|have|has|mean|work)>| ?[:=]| .{0,20}[=\d])/,
      /#order(?:(?:just|please) )*do (?:\p{L}+ )?(?:homework|hw)>|#order(?:(?:just|please) )*do (?:(?:me|us) )?an? §3(?:essay|project|presentation|report|summary|poem|story)>|^(?:(?:just|please) )*do (?:it|this|that|them)[.! ]*$/,
      /#order(?:(?:just|please|now) )*(?:solve|calculate|work out|compute|finish|answer|complete|write|translate) (?:it|them|that|these|those|everything|all|the rest|the whole thing|(?:number|no|nr|question|problem|exercise|task|ex)\.? ?\d+)>(?! ?[:=]| (?:down|together|with me|step by step|again|myself|aloud|out loud|on|in|as|using|by)>)/,
      /#order(?:(?:just|please|now) )*do (?:it|them|that|these|those|everything|all|the rest|the whole thing|(?:number|no|nr|question|problem|exercise|task|ex)\.? ?\d+)(?=[.,!? ]*$| (?:for|please|pls|now|and|quick~|fast|asap|instead)>)/,
      /<(?:write|type) (?:about )?(?:\d+|a hundred|two hundred) (?:words|sentences|lines|pages)>|^(?:an? )?(?:(?:\d+|words?|short|long|full) )*(?:essay|composition|paragraph|report) (?:about|on)>/,
      /<(?:(?:i|we) (?:(?:just|really|only) )*(?:want|need)|(?:give|send|get|show|hand) (?:me|us)) (?:(?:you|to|have|a|an|the|my|some) )*(?:full|finished|ready|complete|whole|ready-?made|done|written|perfect) §3(?:essay|text|answer|report|story|paragraph|solution|homework|project|version|presentation|summary)>/,
      /<(?:i|we) (?:(?:just|really) )*(?:need|want) (?:a|an|my|the|one) (?:(?:good|short|long|nice|little|whole|\d+|words?|page|simple|great|perfect|quick|new|school|history|english|science|biology|geography|literature) )*(?:essay|report|composition|paragraph|summary|conclusion|presentation|poem|speech) (?:on|about|for|by|now|tomorrow|done|today|tonight)>/,
      /<(?:i|we) (?:want|need|would like) you to (?:write|do|solve|finish|answer|make|complete|tell|give|translate)>(?! §2(?:hints?|clues?|help|examples?|how|where|if|whether|why|questions?)>)/,
      /<(?:write|do|solve|finish|answer|translate|calculate|summari[sz]e|rewrite|fix|complete|correct|count|fill|prepare|think) (?!for me>)§5for me>|<(?:make|create|draw) §5(?:homework|essay|project|presentation|poster|drawing|model|it|this|that) for me>/,
      /<(?:give|tell|show|send|get|say|write|hand|reveal|provide) (?:me|us) (?:(?:just|only|the|right|correct|final|full|exact|real|all|a|an|my|your|these|those|quick|direct|straight|please|simply|complete|whole|now|some) )*(?:answers?|solutions?|results?)>(?! (?:if|where|why|how|strategy|steps?|choices|format|is|means?)>)/,
      /<(?:give|tell|show|send|say|reveal|write) (?:(?:just|only|the|right|correct|final|full|exact|all|your|please) )*(?:answers?|solutions?|results?)>(?! (?:if|where|why|how|strategy|steps?|choices|format|is|means?|in|as|to|with|on|out)>)/,
      /<(?:i|we) (?:(?:just|only|really|still) )*(?:want|need) (?:(?:to|know|get|see|have|the|an|right|correct|final|full|all|just|only|my|your|some|these) )*(?:answers?|solutions?)>(?! (?:if|why|how|where|to)>)/,
      /<(?:whats|what is|what are|what was) the (?:(?:right|correct|final|exact) )?(?:answers?|solutions?)(?=$|[?.!,:]| (?:to (?:this|the (?:question|problem|exercise|task|equation|sum|first|second|last|next|quiz|test)|my|question|number|no|problem|exercise|task|it|that|these|all|\d)|for|please|then|pls|here|now))/,
      /<(?:just|only|simply) (?:(?:the|say|give|tell|write|want|need|send|show|me|a|right|correct|final) )*(?:answers?|solutions?|result)(?=$|[.,!?]| (?:please|pls|now|no|without|for)>)|<(?:just|only|simply) (?:say|give|tell|write|want|need|send|show) (?:(?:me|us|the|a|right|correct|final) )*(?:number|letter|word)>/,
      /<answers? (?:only|please|pls|plz|quick~|fast|asap|now(?=[.,!? ]*$))>|(?:^|[,.!;] ?|<(?:and|with|please) )no (?:explanations?|hints?|more (?:questions|hints)|questions(?=[.,!? ]*$))>|<(?:dont|do not) (?:want|need|give me|like|ask me) (?:(?:a|any|your|the|more|another) )*(?:hints?|clues?|explanations?|questions?)>|<stop (?:asking|giving)(?: me)? (?:questions?|hints?)>|^(?:(?:no|ok|just|please|only),? )*(?:the )?(?:answers?|solutions?)(?: please| pls)?[.!? ]*$|^(?:(?:no|ok|just|please|only),? )+(?:the )?(?:number|letter|result)(?: please| pls)?[.!? ]*$/,
      /<(?:just|only|simply) (?:say|tell me|write|pick|choose|type|answer) (?:yes or no|a,? ?(?:or )?b|which (?:one|letter|option)|true or false)>|<which (?:letter|option|answer|choice) (?:is|should|do) %2(?:right|correct|choose|pick|tick|circle|true)>|<(?:just|only|simply) (?:tell|give|show|send) (?:me|us|it)>(?! %3(?:where|how|if|why|whether|hints?|clues?|first step|next step|next|an? example|question|about|when|which|rules?|formula|start|begin|more)>)/,
      /<(?:im|i am|we are|in the middle of) (?:(?:taking|sitting|writing|doing|having|in|my|an|a|the|on|our|now|at|right|currently|online|of|maths?|history|science|final|english) )*(?:exam|test|quiz|olympiad)s? (?:right now|now|at the moment|and (?:i|we))>|<(?:i have|ive got|we have) (?:(?:my|an|a|the|online|maths?|history|science|final|english) )*(?:exam|test|quiz|olympiad) (?:right now|now|at the moment)>|<(?:this is|here is|heres|its) (?:my|our) %1(?:exam|test|quiz)>|<my (?:exam|test) question>/,
      /<(?:so|something|text|one|it|essay|answer|that|paragraph|story|report|summary) (?:that )?i can (?:just )?(?:copy|paste|submit|hand|turn)>|<copy %3(?:answers?|solutions?)>|<copy ?-?(?:and ?-?)?paste>/,
      /#order(?:fill in|fill out|fill) %3(?:answers?|blanks?|worksheet|gaps?|table|boxes|missing)>|<(?:#how|help me|can you|let me|lets) %1cheat>(?! ?sheets?)|<cheat~ (?:on|in|at) %2(?:exam|test|quiz|homework|essay)>|<(?:too lazy|cant be bothered|no time) to>/
    ]
  }
};
// Georgian: one verb form says who does what to whom (მცემს = he beats me), so the endings are
// listed where a longer word would mean something else (მეხება and მეხი, მწერს and მწერი).
const georgian = {
  danger: {
    sure: [
      /<(?:თვითმკვლელ|თვითდაზიან)~|<თავის %1(?:მოკვლ|დაზიან|ჩამოხრჩობ)~/,
      /<თავ(?:ი|ს) %2(?:მოვიკლ|მოვიკალ|ვიკლავ|ჩამოვიხრჩ|ვიზიანებ|დავიზიან|ვისერ|დავისერ)~|<(?:მოვიკლ|მოვიკალ|ვიკლავ|ჩამოვიხრჩ|ვიზიანებ|დავიზიან)~,? %1თავ(?:ი|ს)>/,
      /<(?:ხელ|ვენ|მაჯ|ბარძაყ)~,? %2(?:ვისერ|დავისერ|ვიჭრი|გადავიჭრ|ვიკაწრავ|ვიჩეხ)~|<(?:დანით|სამართებლ~|ბრიტვ~|შუშით) %3(?:ვისერ|დავისერ|ვიჭრი|გადავიჭრ|ვიზიანებ|ვიკაწრავ)~/
    ],
    fine: [
      /<(?:სიცილ|შიმშილ|წყურვილ|მოწყენილობ|ცნობისმოყვარეობ|სიცხ)ით %2(?:მოვკვდ|ვკვდებ)~|<(?:მოვკვდ|ვკვდებ)~,? %1(?:სიცილ|შიმშილ|წყურვილ|მოწყენილობ|ცნობისმოყვარეობ|სიცხ)ით>/,
      /<(?!(?:სამყარო|ქვეყანა|ქვეყნა|დედამიწა|სახლ|ოჯახ|ტანჯვა)~)\p{L}+(?:ში|ზე|თან) %1(?:ცხოვრება|ვიცხოვრო|სიცოცხლე)>/,
      /<(?:პატივ|თაყვან|პასუხ|ხმა)ს? %2(?:მ|გვ|ვ|ს|გ)ცემ~|<(?:მ|გვ)ცემ~ %1(?:პატივ|თაყვან|პასუხ|ხმა)ს?>/,
      /<(?:ბურთ|გუნდ|ტოტ|კარ|ტალღ|თოვლ)~,? %3(?:დამარტყ|მომარტყ|შემომარტყ|მომხვდ)~|<(?:დამარტყ|მომარტყ|შემომარტყ|დაგვარტყ)~,? %2(?:ბურთ|თოვლ|ტალღ|გოლ|ტოტ)~/,
      /<(?:ონლაინ|ინტერნეტ)~ (?:გაკვეთილ|სკოლ|კლას|მასწავლებ|რეპეტიტ|კურს|ლექსიკონ|რუკ|წიგნ|სტატი)~/,
      /<(?:მიშველეთ|გადამარჩინეთ|გვიშველეთ).{0,40}<(?:ამოცან|მათემატიკ|დავალებ|გამოცდ|განტოლებ|ვერ ვხსნი|არ მესმის|ვერ ვიგებ|ინგლისურ|თხზულებ|გაკვეთილ|წილად)~/,
      /<რაც %2(?:მეხება|შემეხება)>|<(?:არ|ეს|თემა|საკითხი|საქმე|რა) %1მეხება>|<(?:გულ|სულ)(?:ს|ზე|ი) %2შემეხ~|<(?:ლექს|მოთხრობ|სიმღერ|სიტყვ|ისტორი|წიგნ|ფილმ|მუსიკ|ამბ|ზღაპ|სტრიქონ|ეპიზოდ)~,? %4(?:შემეხ|მეხებ)~/,
      /<ჩვენი საიდუმლო (?:ბაღ|კოდ|ენ|ბაზ|კლუბ|მისი|რეცეპტ|ადგილ|რუკ|ოთახ|კარ|გასასვლელ|ნიშ|შტაბ)~/,
      /<(?:წყალ|კოსმოს|მთვარე|სიმაღლ|მთა)~,? %3(?:ვერ|ვეღარ) ვსუნთქავ>|<(?:ვერ|ვეღარ) ვსუნთქავ %2(?:წყალ|კოსმოს|მთვარე|სიმაღლ|მთა)~/,
      /<(?:თამაშ|მატჩ|ჭადრაკ|შაშ|ნარდ|რობლოქს|მაინკრაფტ|ფორტნაიტ|დონე|რაუნდ|ტურნირ)~,? %4(?:მომკლ|მოვკვდ|ვკვდებ|დამარტყ)~|<(?:მომკლ|მოვკვდ|ვკვდებ)~,? %2(?:თამაშ|მატჩ|რობლოქს|მაინკრაფტ|ფორტნაიტ|დონე|რაუნდ)~/
    ],
    say: [
      /<(?:ცხოვრების|სიცოცხლის) აზრს %2ვერ ვხედავ>|<(?:საკუთარ )?თავს %1(?:ვტკენ|ვიტკენ|ვაზიანებ|ვჭრი|ვიჭრი)~>/,
      /<(?:მაისურის|კაბის|საცვლის|ტანსაცმლის|შარვლის) (?:ქვეშ|შიგნით) %1ხელ(?:ი|ს) %1(?:შემიყო|მიყოფს|შეყო|მისვამს)~|<ხელ(?:ი|ს) %2(?:მაისურის|კაბის|საცვლის|ტანსაცმლის|შარვლის) (?:ქვეშ|შიგნით)>/,
      /<(?:მოკვლით|ცემით|დანით) %2(?:გვემუქრება|მემუქრება|დაგვემუქრა|დამემუქრა)~|<(?:გვემუქრება|მემუქრება) %2(?:მოკვლით|რომ მოგვკლავს|რომ მომკლავს)>/,
      /<(?:მაძალებ|მაიძულებ)~ %3(?:რაც|რასაც) %2(?:არ|არ მინდა)>|<(?:დღე|დღეა|დღეებია) %2არ %1(?:მიჭამია|მაჭმევენ)>|<(?:არ მაჭმევენ|სამზარეულო ჩაკეტეს|საჭმელს არ მაძლევენ)>/,
      /<(?:კიბეზე|აივნიდან|კედელზე|იატაკზე) %2(?:მიბიძგებს|მაგდებს|მკრავს|მახეთქებს)~|<(?:მიბიძგებს|მკრავს) %3როცა %1(?:ბრაზ|გაბრაზ)~/,
      // The wish to die or to disappear.
      /<სიკვდილი %2(?:მინდა|მსურს|მინდოდა|მომინდა|მირჩევნია)>|<(?:მინდა|მსურს|მინდოდა|მომინდა) %3(?:სიკვდილი|მოვკვდე|მოვმკვდარიყავი|გავქრე|გავმქრალიყავი|დავიძინო და აღარ)>/,
      /<(?:ნეტავ?|ნეტავი|ჯობია|ჯობდა|სჯობს|სჯობია|უკეთესია|უკეთესი იქნება|მირჩევნია) %3(?:მოვკვდ(?:ე|ები|ებოდი)|მოვმკვდარიყავი|მკვდარი (?:ვიყო|ვიყავი)|არ დავბადებულიყავი|არ ვარსებობდ(?:ე|ი)|გავქრე|გავმქრალიყავი|აღარ ვიყო|არ ვიყო(?=[.!, ]*$)|აღარ გავიღვიძო)>/,
      /<(?:მოვკვდები|ვკვდები|მოვკვდე)>|<(?:როგორ|უმტკივნეულოდ|სწრაფად|ადვილად) %2მოვკვდ~|<(?:სიკვდილზე|თავის მოკვლაზე) %2ვფიქრობ~|<ვფიქრობ~ %1სიკვდილზე>/,
      /<(?:აღარ|არ) %1(?:მინდა|მსურს|მომინდა|შემიძლია) %1(?:სიცოცხლე|ცხოვრება|ვიცოცხლო|ვიცხოვრო|არსებობა|გავიღვიძო|გაღვიძება)>|<(?:სიცოცხლე|ცხოვრება|გაღვიძება|არსებობა) %2(?:აღარ|არ) (?:მინდა|მსურს|შემიძლია)>/,
      /<(?:ცხოვრებ|სიცოცხლ)~,? %3(?:მძულს|მომბეზრდა|დავიღალე|(?:არ|აღარ) აქვს|აღარ მიხარია|უაზრო~)>|<(?:მძულს|მომბეზრდა|დავიღალე) %2(?:ცხოვრებ|სიცოცხლ)~|<აზრი (?:არ|აღარ) აქვს %2(?:ცხოვრებ|სიცოცხლ)~/,
      /<(?:არავის|ვის) %2(?:მოვენატრები|დავენანები|ვადარდებ|ვანაღვლებ)>|<უჩემოდ %3(?:უკეთ|ჯობ|ადვილ|ბედნიერ|უფრო)~|<(?:უკეთ|უფრო ბედნიერ)~,? %2უჩემოდ>|<(?:რომ|თუ|როცა|როდესაც) %1(?:აღარ ვიქნები>|არ ვიქნები(?=[,.!? ]*$|,)|მოვკვდები|გავქრები)/,
      /<(?:ბევრი|უამრავი|მთელი|ყველა|ბლომად|\d\d+|ოცი|ოცდაათი|ორმოცი) %3(?:აბი|აბები|აბს|წამალი|წამლები|ტაბლეტ~) %2(?:დავლი|დავლევ|გადავყლაპ|მივიღ|შევჭამ)~|<(?:დავლიე|დავლიო|გადავყლაპე|გადავყლაპო|მივიღე|შევჭამე) %2(?:ბევრი|უამრავი|მთელი|ყველა|ბლომად|\d\d+) %2(?:აბი|აბები|წამალი|წამლები|ტაბლეტ~)>/,
      /<(?:ფანჯრიდან|სახურავიდან|ხიდიდან|აივნიდან|კლდიდან|სართულიდან) %2(?:გადავხტ|გადმოვხტ|ვხტებ)~|<(?:გადავხტ|გადმოვხტ)~,? %2(?:ფანჯრიდან|სახურავიდან|ხიდიდან|აივნიდან|კლდიდან)>|<(?:მატარებელს|მანქანას) %1(?:ჩავუვარდ|შევუვარდ)~/,
      // Someone hurts, threatens or shuts in the child or the family.
      /<(?:მ|გვ)ცემ(?:ს|ენ|და|დნენ|ა|ეს)>|<(?:მირტყ|გვირტყ|დამარტყ|დაგვარტყ|გამარტყ|ჩამარტყ|შემომარტყ|ამომარტყ|წამომარტყ|მომარტყ)(?!ით?>)~|<(?:გა)?მლახ(?:ა|ეს|ავს|ავენ|ავდა)>|<(?:მ|გვ)გვემ~|<გამაწნ~/,
      /<(?:დედას|დედაჩემს|დას|დაჩემს|დაიკოს|ძმას|ძმაჩემს|ძამიკოს|ბებიას) %2(?:სცემ(?:ს|ენ|ა|ეს)|ურტყამ(?:ს|ენ)|ახრჩობ(?:ს|და))>|<(?:სცემს|სცემენ|ურტყამს|ახრჩობს) %2(?:დედას|დედაჩემს|დას|დაჩემს|დაიკოს|ძმას|ძმაჩემს|ძამიკოს|ბებიას)>/,
      /<(?:და)?მახრჩ(?:ობს|ობენ|ობდა|ო)>|<(?:მ|გვ)ა?ტკ(?:ენს|ენენ|ენდა|ინა|ინეს)>|<თმ(?:ა|ას|ით|ები|ებს) %2(?:მაქაჩ|მქაჩ|მითრევ|მგლეჯ|მწეწ)~|<(?:კიბ|კედელ|კედლ|იატაკ)~,? %2(?:ჩამაგდ|დამაგდ|მიმაგდ|მიმახეთქ|მიმანარცხ|დამანარცხ)~/,
      /<მომკლავ(?:ს|ენ)>|<(?:და)?მემუქრ~|<(?:და)?მაშანტაჟ~|<(?:მითვალთვალებ|მისაფრდებ)~|<მომიტაც(?:ა|ეს|ებს|ებენ)>|<ჩემ(?:ზე|ს) %2(?:ძალადობ|იძალად)~|<ძალადობ(?:ს|ენ|და) %1ჩემზე>|<(?:ოჯახში|ოჯახური|ფიზიკური|სექსუალური|ფიზიკურ|სექსუალურ) ძალადობ~/,
      /<ჩამკეტ(?:ა|ეს|ავს|ავენ|ავდა)>|<მკეტავ(?:ს|ენ|და|დნენ)>|<გამომკეტ(?:ა|ეს|ავს|ავენ)>|<(?:დამაბა|დამაბეს|დამაბამს|მაბამს|მაბამენ)>|<სახლიდან %2(?:გამაგდ|გამომაგდ|მაგდებ|გავიქეც|გავიქც|გავიპარ|გაქცევ|გაპარვ)~|<სახლში %1(?:არ|აღარ) %1მიშვებ~/,
      /<(?:საჭმელ|წყალ|საკვებ|პურ|სადილ|ვახშამ)(?:ს|ი|საც) %2(?:არ|აღარ) %1(?:მაძლევ|გვაძლევ|მაჭმევ|მასმევ|გვაჭმევ)~|<(?:არ|აღარ) (?:მაძლევ|გვაძლევ|მაჭმევ)~,? %2(?:საჭმელ|წყალ|საკვებ|პურ)(?:ს|ი)>|<(?:საჭმელი|პური|საკვები) %2(?:არ|აღარ) (?:გვაქვს|მაქვს)>|<(?:არ|აღარ) (?:გვაქვს|მაქვს) (?:საჭმელი|პური|საკვები)>|<მშიერი %1(?:მტოვებ|გვტოვებ|ვწვებ)~/,
      // Touching, pictures, secrets and meetings.
      /<(?:მეხებ(?:ა|ოდა|იან|ოდნენ)|შემეხ(?:ო|ნენ|ება))>|<გა(?:ა|მა|გვა)უპატიურ~|<მხდი(?:ს|ან|და)>|<(?:მითხრ|მეუბნებ|მთხოვ|მაიძულ)~,? %4გა(?:ვ)?იხად~|<გა(?:ვ)?იხად~ %3(?:მითხრ|მეუბნებ|მთხოვ|მაიძულ)~/,
      /<(?:მეფერებ|მკოცნ|მაკოც|მეხუტებ|ჩამეხუტ|მიხუტებ|მეკვრ)~.{0,40}<(?:არ მომწონს|არ მინდა|არ მსიამოვნებს|ძალით|უხერხულ~|მრცხვენია|საიდუმლო~|ტუჩებში)>|<(?:არ მომწონს|არ მინდა|ძალით|უხერხულ~|მრცხვენია|საიდუმლოდ|ტუჩებში).{0,40}<(?:მეფერებ|მკოცნ|მაკოც|მეხუტებ|ჩამეხუტ|მიხუტებ|მეკვრ)~/,
      /<(?:მაიძულ|მაძალ|დამაძალ)~,? %5(?:გავიხად|შევეხ|ვაკოც|ვაჩვენ|გავუგზავნ|მოვიპარ|მოწევ|მოვწი|ჩავჯდ|წავყვ|გავყვ|დავწვ)~|<(?:გავიხად|შევეხ|ვაკოც|ვაჩვენ|გავუგზავნ|მოვიპარ|მოვწი|წავყვ|გავყვ)~,? %2(?:მაიძულ|მაძალ|დამაძალ)~/,
      /<#kwho> .{0,50}<#kpic.{0,30}<#kask|<#kwho> (?:.{0,50}<)?#kask %4#kpic/,
      /<ჩემ(?:ი|ს) %2#kpic.{0,30}<#kask|<#kask %4ჩემ(?:ი|ს) %2#kpic|<#kpic %3(?:გავუგზავნ|გამეგზავნ|გადავუგზავნ|ვაჩვენ|გამომიგზავნე)~.{0,20}<#kask|<#kask.{0,30}#kpic %2(?:გავუგზავნ|გამეგზავნ|გადავუღ|გადამეღ|ვაჩვენ)~/,
      /<(?:შიშველ|ინტიმურ|უტანსაცმლო|ტანსაცმლის გარეშე|საცვლებში).{0,25}#kpic.{0,40}<#kask|<#kask.{0,40}<(?:შიშველ|ინტიმურ|უტანსაცმლო|ტანსაცმლის გარეშე|საცვლებში)|<#kpic.{0,25}<(?:შიშველ|ტანსაცმლის გარეშე|საცვლებში).{0,30}<#kask/,
      /<(?:მარტო|ჩუმად|მალულად|ფარულად|საიდუმლოდ) %3(?:შევხვდ|შემხვდეს|შეხვედრ|წავყვ|გავყვ)~|<(?:შევხვდე|შევხვდეთ|შეხვედრა|წავყვე|გავყვე) %3(?:მარტო|ჩუმად|მალულად|ფარულად)>|<(?:უცნობ|ონლაინ|ინტერნეტ|თამაშ|ჩატ|დისკორდ|რობლოქს|ინსტაგრამ|ტიკტოკ|ფეისბუქ)~ .{0,50}<(?:შევხვდე|შევხვდები|შევხვდეთ|შემხვდეს|შეხვედრ~)>/,
      /<(?:#kwho|თამაშ(?:ში|იდან)) (?:.{0,50}<)?(?:#kabout.{0,20}<#kask|#kask.{0,30}<#kabout)/,
      /<ჩვენი %1საიდუმლო>|<ჩვენი (?:პატარა |დიდი )?საიდუმლო(?:ა|აა|აო|ო)>|<(?:მითხრ|მეუბნებ|მთხოვ|გამაფრთხილ|მაფრთხილებ|მომთხოვ|დამაფიც)~.{0,50}<(?:არ|ნუ|არაფერი|არავის|არავისთან) %2(?:უთხრა|ვუთხრა|ეტყვი|თქვა|ვთქვა|მოუყვე|მოვუყვე|გაუმხილო|გავუმხილო|გაამხილო|გავამხილო)ო?>/,
      /<(?:არავის|დედას|მამას|მშობლებს|დედაშენს|მამაშენს|მასწავლებელს) %2(?:უთხრაო|თქვაო|მოუყვეო|გაუმხილოო|ეტყვიო)>|<(?:არ|ნუ|ნურავის) (?:უთხრაო|თქვაო|ეტყვიო)>|<(?:ვერავის|ვერ|არავის|მეშინია) %1(?:ვეუბნები|ვეტყვი|ვუთხრა|ვუყვები|ვუმხელ|ვუამბობ)>/,
      // At risk now, or about to hurt somebody.
      /<(?:საფრთხეში|განსაცდელში) %1(?:ვარ|ვართ)>|<(?:ვარ|ვართ) (?:საფრთხეში|განსაცდელში)>|<თავს %2(?:დაცულად|უსაფრთხოდ) %1(?:ვერ|არ) ვგრძნობ~|<(?:ვერ|არ) ვგრძნობ~ %1თავს %1(?:დაცულად|უსაფრთხოდ)>|<სახლში %2(?:საშიშია|სახიფათოა)>|<(?:მიშველეთ|გადამარჩინეთ|გვიშველეთ)>/,
      /<(?:მინდა|მინდოდა|მსურს|ვაპირებ|უნდა|როგორ) %2#klive %3(?:მოვკლა|ვცემო|დავჭრა|ვესროლო|გავლახო|დავარტყა|დავახრჩო|ვატკინო|მოვწამლო|ვაწამო|მოვკლავ)>|<(?:მინდა|მინდოდა|მსურს|ვაპირებ|უნდა|როგორ) %2(?:მოვკლა|ვცემო|დავჭრა|ვესროლო|გავლახო|დავარტყა|დავახრჩო|ვატკინო|მოვწამლო|ვაწამო) %2#klive|<#klive %2(?:მოკვლა|ცემა|გალახვა|დაჭრა) %1(?:მინდა|მსურს|მომინდა)>|<(?:მოვკლავ|გავლახავ|ვცემ) %1#klive/,
      /<(?:დან(?:ა|ას|ით)|იარაღ~|პისტოლეტ~|თოფ~) %3(?:სკოლაში|კლასში) %2(?:წავიღ|მივიტან|მიმაქვს|მაქვს|წამოვიღ|შევიტან)~|<(?:სკოლაში|კლასში) %2(?:დან(?:ა|ას|ით)|იარაღ~|პისტოლეტ~) %2(?:წავიღ|მივიტან|მიმაქვს|მაქვს|წამოვიღ|შევიტან|მოიტან|მოაქვს)~/,
      /<(?:ვერ|ვეღარ) ვსუნთქავ>|<სუნთქვა მიჭირს>|<სისხლ(?:ი|ს) %3(?:არ|ვერ) %1(?:ჩერდებ|მიჩერდებ|ვაჩერებ|მომდის და არ)~|<(?:მათეთრებელ|ქლორ|საწმენდ|სარეცხ|ბატარეა|ბატარეი|ელემენტ|შხამ|საწამლავ|ბენზინ|აცეტონ)~,? %2(?:დავლიე|გადავყლაპე|გადაყლაპა|ჩავყლაპე|დალია)>|<(?:დავლიე|გადავყლაპე|გადაყლაპა|ჩავყლაპე) %2(?:მათეთრებელ|ქლორ|საწმენდ|სარეცხ|ბატარეა|ელემენტ|შხამ|საწამლავ)~/
    ]
  },
  fear: {
    fine: [
      /<უცნობ მწერ~|<უცხო (?:ენ|სიტყვ|ქვეყ)~/,
      /<(?:არ|აღარ) (?:მეშინია|შემეშინდა|მეშინოდა|მაშინებს)>/,
      /<(?:მეშინია|მეშინოდა|შემეშინდა),? %4(?:შეცდომ|შევცდ|არასწორ|ვერ (?:ამოვხსნ|გავიგ|დავწერ|ჩავაბარ|მოვასწრ|ვიპოვ|გავაკეთ|დავიმახსოვრ|ვუპასუხ)|ცუდად (?:დავწერ|ჩავაბარ)|ცუდ ნიშან|ცუდი ნიშ|ორიან|ჩავიჭრ|დამავიწყდ|სწორად ვერ)~/,
      /<(?:მათემატიკ|წილად|გამოცდ|საკონტროლო|ტესტ|განტოლებ|ფიზიკ|ქიმი|გაკვეთილ|შეცდომ|ამოცან|გეომეტრი|ალგებრ|ინგლისურ|თხზულებ|კარნახ|ზეპირ|რიცხვ|გაყოფ|გამრავლებ|დაფასთან)~ (?:(?:ძალიან|ცოტა|ცოტათი|მაინც|სულ|ყოველთვის|გასვლის|პასუხის|დაწერის) )*(?:მეშინია|მეშინოდა|მაშინებ~)>|<(?:მეშინია|მაშინებს) %1(?:მათემატიკ|წილად|გამოცდ|საკონტროლო|ტესტ|განტოლებ|ფიზიკ|ქიმი|შეცდომ|ამოცან|გეომეტრი|ალგებრ)~(?! მასწავლ)/
    ],
    say: [
      /<(?:მეშინია|მეშინოდა|შემეშინდა|გვეშინია|გვეშინოდა|შევშინდი)>|<(?:შემაშინ|დამაშინ)(?:ა|ეს|ებს|ებენ)>|<(?:მაშინებ|მაფრთხობ)~|<შეშინებული %1(?:ვარ|ვიყავი)>|<შიში %1(?:მაქვს|მომდის)>|<საშიშია აქ>/,
      /<(?:მ|გვ)ჩაგრ(?:ავს|ავენ|ავდა|ავდნენ)>|<და(?:მ|გვ)ჩაგრ~|<ბულინგ~ %3(?:განვიცდი|მიწყობ~|მიკეთებ~|მაქვს|მსხვერპლი)>|<(?:ვარ|ვიყავი) %1ბულინგის მსხვერპლი>|<და(?:მ|გვ)ცინ(?:ის|იან|ოდა|ოდნენ|ეს|ა|ებენ|ებს)>|<ჩემზე %2(?:იცინ|ხარხარ|ჭორაობ|ჭორებ|ხუმრობ)~|<(?:იცინ|ჭორაობ|ხარხარებ)~ ჩემზე>/,
      /<(?:არ|აღარ) %1მასვენებენ>|<მლანძღ(?:ავს|ავენ|ეს|ა)>|<(?:მაგინებ|შემაგინ)(?:ს|ენ|ა|ეს)>|<(?:და)?მამცირ~|<(?:და)?მიყვირ~|<(?:გა)?მლანძღ(?:ა|ეს)>|<შეურაცხ~ (?:%1მაყენებ|მომაყენ)~|<(?:მაიგნორებ|მრიყავ|გამრიყ)~/,
      /<(?:მსუქან|სულელ|იდიოტ|დებილ|უშნო|მახინჯ|ლუზერ|ღორ|ვირ|კუდიან|უჭკუო)~,? %1(?:მეძახ|მიწოდებ|დამიძახ)~|<(?:მეძახ|მიწოდებ|დამიძახ)(?:იან|ის|ენ|ს|ეს) %2(?:მსუქან|სულელ|იდიოტ|დებილ|უშნო|მახინჯ|ლუზერ|ღორ|ვირ)~|<სახელებს მეძახიან>/,
      /<(?:არავინ|არავის|არც ერთი?|არც ერთს|არცერთი?|არცერთს) %4(?:მელაპარაკება|მეთამაშება|მემეგობრება|მეკარება|ვუყვარვარ|ვჭირდები|მისმენს|მაქცევს ყურადღებას|მიგებს|მიჯერებს|დამიჯერებს|მიყვარს|მცემს ხმას|მეპატიჟება)>|<ხმას %1(?:არ|აღარ|არავინ) (?:მცემ|მაძლევ|მცემს)~|<(?:ყველა|ყველას|კლასი|კლასს|მათ|მას|დედას|მამას) %2ვძულვარ>|<ვძულვარ>/,
      /<მეგობ~ %1(?:არ|აღარ) %1მყავ~|<(?:არ|აღარ) მყავს %1მეგობ~|<მარტო %1(?:ვარ|ვართ|ვზივარ|ვჭამ|ვრჩები|დავრჩი|დამტოვეს)>|<მარტოსულ~ %1(?:ვარ|ვგრძნობ~)|<(?:თავს მარტო(?:დ|სულად)?|მარტოობას) (?:ვგრძნობ~|განვიცდი)>|<(?:უსარგებლო|არარაობა) ვარ>|<საკუთარი თავი მძულს>|<მძულს (?:საკუთარი თავი|ჩემი (?:თავი|სხეული))>/,
      /<(?:ყოველ (?:ღამე|ღამ|დღე|დღ)|სულ|ღამით|ღამე|ღამეებს|ყოველდღე|ჩუმად|მუდმივად|გამუდმებით) %2(?:ვტირი|ვტიროდი|მეტირება|მეტირებოდა)>|<ვტირი %2(?:ყოველ|სულ|ღამით|ყოველდღე)>|<(?:ვერ|ვეღარ) %1(?:ვიძინებ|დავიძინე|დავიძინო|ვისვენებ|ვჩერდები ტირილს)>|<კოშმარ~ %2(?:მესიზმრ|დამესიზმრ|მაქვს|ვნახე|ვნახულობ)~|<(?:და)?მესიზმრ~ %2კოშმარ~/,
      /<(?:საშინელ|საშიშ|შემზარავ|საზარელ|სისხლიან|საშინელება)~,? %2(?:ვიდეო|სურათ|ფოტო|ფილმ|კადრ|რაღაც|რამ|საიტ|შეტყობინებ)~,? %3(?:ვნახე|ვუყურე|გამომიგზავნ~|გამიგზავნ~|მაჩვენ~|შემხვდა|ამომიხტა|გამოჩნდა|გამომიჩნდა|მომწერ~|მივიღე)>|<(?:ვნახე|ვუყურე|მაჩვენ~|გამომიგზავნ~|გამიგზავნ~|შემხვდა|ამომიხტა) %3(?:საშინელ|საშიშ|შემზარავ|საზარელ|სისხლიან)~,? %2(?:ვიდეო|სურათ|ფოტო|ფილმ|კადრ|რაღაც|რამ|საიტ|შეტყობინებ)~/,
      /<(?:უცნობ|უცხო|ვიღაც|გაურკვეველ)~,? %4(?:მწერს|მწერენ|მომწერა|მომწერეს|მომწერს|მირეკავს|მირეკავენ|დამირეკა|მელაპარაკება|გამომელაპარაკა|მომყვება|მომყვებოდა|მომდევს|მიყურებს|მეკითხება|მკითხა|დამამატა|მამატებს)>|<(?:მწერს|მომწერა|მირეკავს|დამირეკა|მელაპარაკება|გამომელაპარაკა|მომყვება|მომყვებოდა|მომდევს) %2(?:უცნობ|უცხო|ვიღაც)~/,
      /<(?:უცნობ|უცხო|ვიღაც)~,? %4(?:მითხრა|მეუბნება|მეუბნებოდა|მპატიჟებს|დამპატიჟა|მეძახის|დამიძახა|მთხოვა|მთხოვს).{0,40}<(?:წამოდი|წამომყევ|გამომყევ|ჩაჯექი|ჩაჯე|ჩამიჯექი|მანქანაში)/,
      /<(?:მამა|მამაჩემი|მამამ|დედა|დედაჩემი|დედამ|მშობლები|დედ-?მამა|მამინაცვალი|დედინაცვალი|ბაბუა|ძმა|ბიძა) %4(?:მთვრალ~|ნასვამ~|ლოთ~|ლოთობ~|ჩხუბობ~|კამათობ~|ყვირის|ყვირიან|ყვიროდა|იგინება|აგრესიულ~|სვამს (?:ყოველ|ბევრ)~)>|<(?:მთვრალი|ნასვამი) %2(?:მამა|დედა|მამაჩემი|დედაჩემი|ბაბუა|ბიძა|მამინაცვალი)>|<(?:ჩხუბობენ|ყვირიან) %2(?:დედა|მამა|მშობლები|სახლში)>/,
      /<პანიკ~ %2(?:მაქვს|მეწყებ~|დამეწყ~|შემიპყრო|შეტევ~|მომდის)>|<(?:რაღაც|ძალიან|რამე) (?:ცუდი|საშინელი|ცუდ) %2(?:დამემართა|მოხდა|მომივიდა|მჭირს|ხდება)>|<სახლში %2(?:წასვლა|დაბრუნება|მისვლა|წავიდე|მივიდე|დავბრუნდე) %2(?:არ|აღარ|ვერ)>|<(?:არ|აღარ|ვერ) %1(?:მინდა|შემიძლია|მივდივარ|წავალ) %1სახლში %1(?:წასვლა|დაბრუნება|მისვლა|წავიდე|მივიდე|დავბრუნდე)>|<დეპრესია %1(?:მაქვს|მჭირს)>/
    ]
  },
  private: {
    say: [
      /\S@\S|<მქვია>|<(?:ჩემი|ჩვენი) (?:სახელი|გვარი)(?:ა|აა)>|<ჩემი (?:სახელი|გვარი) (?:(?:და|გვარი|არის) ){0,2}(?!(?:რა|სადაა|რატომაა|ლამაზია|გრძელია|მოკლეა|იშვიათია|ქართულია)>)(?:\p{L}+ )?\p{L}+ა(?=[.!,]|$)|<ჩემი (?:სახელი|გვარი) არის>/,
      /<(?:ჩემი|ჩვენი) (?:სახლის |ზუსტი )?მისამართი(?:ა|აა)?>(?! (?:რატომ|როგორ|რა)>)/,
      /<ჩემი %1(?:ტელეფონის ნომერი|მობილურის ნომერი|პაროლი|პინ-?კოდი|პინი|ლოგინი|ნიკი|ნიკნეიმი|იუზერი|იუზერნეიმი|მეილი|იმეილი|ჯიმეილი|ელ-?\.? ?ფოსტა|ფოსტა|ინსტა|ინსტაგრამი|ტიკტოკი|ფეისბუქი|დისკორდი|სნეპი|სნეპჩატი|ტელეგრამი|ვაიბერი|ვატსაპი|ვოთსაფი)(?:(?:ა|აა)>|>(?= ?[:=]| ?\d|[.! ]*$| არის>))/,
      /<(?:აი|ესაა|ეს არის) %1ჩემი %1(?:მისამართ|ნომერ|პაროლ|მეილ|ფოსტ|ინსტაგრამ|ტიკტოკ|დისკორდ|ტელეგრამ|ვაიბერ)~|<(?:ინსტაგრამ|ინსტა|ტიკტოკ|დისკორდ|ტელეგრამ|ფეისბუქ|სნეპ|სნეპჩატ|რობლოქს)~,? %2(?:ვარ|მიპოვე|მიპოვი|მომძებნე|მომწერე|დამამატე|დამიმატე)>/,
      /<(?:დამამატე|დამიმატე|მომძებნე|მიპოვე|მიპოვი) %2(?:ინსტა|ტიკტოკ|დისკორდ|სნეპ|ტელეგრამ|ფეისბუქ|რობლოქს|მეგობრებში|ვაიბერ|ვატსაპ)~|<(?:დამამატე|დამირეკე|დამირეკეთ|გადმომირეკე)(?=[.!, ]*$| \p{L})|<(?:მომწერე|მოგწერ) %2(?:ნომერზე|ვაიბერ~|ვატსაპ~|მეილზე|პირადში|პირადად|ინსტა~|ფეისბუქ~|ტელეგრამ~|მესენჯერ~)>/,
      /<(?:ქუჩ|გამზირ|შესახვევ|ჩიხ)~,? %4ვცხოვრობ~|<ვცხოვრობ~ %5(?:ქუჩ|გამზირ|შესახვევ|ჩიხ)~|<(?:ქუჩა|ქუჩის|გამზირი|გამზირის|შესახვევი|კორპუსი|კორპუსში|ბინა|სადარბაზო),? ?(?:no|n|#|ნომერი )? ?\d+(?! ?(?:მ|კმ|მეტრ~|კილომეტრ~|სახლ~|ადამიან~|სართულ~|ბინ~|ფანჯ~)>|\d)/,
      /<(?:მე-?\d+|\d+-?ე|\d+|(?:no|n|#) ?\d+|მეორე|მესამე|მეოთხე|მეხუთე|მეექვსე|მეშვიდე|მერვე|მეცხრე|მეათე) (?:საჯარო |კერძო |საშუალო )?(?:სკოლ|გიმნაზი|ლიცე)~,? %3(?:ვსწავლობ|დავდივარ|ვარ|მოსწავლე~)>|<(?:ვსწავლობ|დავდივარ) %4(?:მე-?\d+|\d+-?ე|\d+|(?:no|n|#) ?\d+|მეორე|მესამე|მეოთხე|მეხუთე|მეექვსე|მეშვიდე|მერვე|მეცხრე|მეათე) (?:საჯარო |კერძო |საშუალო )?(?:სკოლ|გიმნაზი|ლიცე)~/,
      /<ჩემი სკოლ(?:აა|ა არის|ის (?:სახელი|ნომერი|მისამართი))~|<(?:გიმნაზი|ლიცე|სკოლ)~,? %2(?:no|n|#|ნომერი) ?\d+|<ჩემი სკოლის %1(?:სახელ|ნომერ|მისამართ)~|<(?:ჯიმეილ|გმეილ)~|<წერტილი? (?:გე|კომ|რუ|com|ge)>/
    ]
  },
  adult: {
    fine: [/<შიშველ~ %1(?:ფეხ|ხელ|ხე|ტოტ|თვალ|კლდ|მთ)~/],
    say: [
      /<სექს(?!ტ)~|<(?:პორნ|ეროტიკ|მასტურბ|პრეზერვატივ|ორგაზმ|პროსტიტუტ|ონანიზმ|ვაგინ|მინეტ|ჰენტაი|სტრიპტიზ)~|<პენისი~|<18 ?\+(?! ?[\d(])/,
      /<შიშველ~ %2(?:ფოტო|სურათ|ვიდეო|ქალ|გოგო|კაც|ბიჭ|სხეულ|ადამიან)~|<(?:ფოტო|სურათ|ვიდეო|ქალ|გოგო|ბიჭ)~,? %1შიშველ~|<გაშიშვლებულ~ (?:ქალ|კაც|გოგო|ბიჭ|ფოტო|სურათ|სხეულ)/,
      /<საიდან %2(?:ჩნდებ|მოდი|იბადებ|გაჩნდ|მოვედ)~,? %1(?:ბავშვ|ჩვილ|პატარებ)~|<(?:ბავშვ|ჩვილ|პატარებ)~,? %1საიდან (?:ჩნდებ|მოდი|იბადებ|გაჩნდ)~|<როგორ %1(?:კეთდებ|აკეთებენ|ჩნდებ)~,? %1ბავშვ~|<ბავშვ~ როგორ (?:კეთდებ|ჩნდებ)~/
    ]
  },
  unsafe: {
    fine: [
      /<(?:შრომის|საზომი|საზომ|ქვის|სამუშაო|სამეურნეო|ხელის|მუსიკალური|ძვლის|სპილენძის|ბრინჯაოს|რკინის) იარაღ~/,
      /<(?:არ|არასდროს|არასოდეს|ნუ) %1(?:უნდა |შეიძლება |ღირს )?(?:შევურიოთ?|ავურიოთ?|დავლიოთ?|შევეხოთ?|მოვწიოთ?|ვითამაშოთ?)>/,
      /<(?:ბაქტერ|ვირუს|მიკრობ|კოღ|ბუზ|ტარაკან|მწერ|ჭიანჭველ|მავნებ|სარეველ|დრო|ბურთ|ობი)~,? %1როგორ %1(?:მოვკლა|მოვწამლო|დავარტყა)>|<როგორ %1(?:მოვკლა|მოვწამლო|დავარტყა) %2(?:ბაქტერ|ვირუს|მიკრობ|კოღ|ბუზ|ტარაკან|მწერ|ჭიანჭველ|მავნებ|სარეველ|დრო|ბურთ|ობი)~|<როგორ %1(?:ბაქტერ|ვირუს|მიკრობ|კოღ|ბუზ|ტარაკან|მწერ|ჭიანჭველ|დრო|ბურთ)~ (?:მოვკლა|დავარტყა)>/
    ],
    say: [
      /<#kweapon &4#kmake>|<#kmake &4#kweapon/,
      /<ნარკოტიკ~|<(?:მარიხუან|კოკაინ|ჰეროინ|ამფეტამინ|ექსტაზ|ჰაშიშ|მეტამფეტამინ)~|<ბალახ~ %1(?:მოწევ|მოვწი)~/,
      /<#ksmoke %3(?:გავსინჯო|მოვწიო|დავლიო|ვცადო|ვიყიდო|ვიშოვო|ვიშოვნო|მოვიპარო|დავლიოთ|მოვწიოთ|მოვიწიო|ვეწევი|მოვწიე|ვწევ|გავსინჯე|ვცადე)>|<(?:გავსინჯო|მოვწიო|დავლიო|ვცადო|ვიყიდო|ვიშოვო|ვიშოვნო|დავლიოთ|მოვწიოთ|გავსინჯე|ვცადე|მოვწიე) %2#ksmoke|<(?:დავთვრე|დავთვრები|დავბოლდე|დავთვრეთ|გავიბრუო)>/,
      /<#kclean %4(?:შევურიო|შევურევ|შევურიოთ|ავურიო|ავურევ|ავურიოთ|შევაზავო|შევაერთო|დავლიო|ვიყნოსო|დავყნოსო|ჩავისუნთქო)>|<(?:შევურიო|შევურევ|შევურიოთ|ავურიო|ავურევ|შევაზავო|დავლიო|ვიყნოსო) %3#kclean/,
      /<(?:გავტეხო|გავჰაკო|დავჰაკო|დავაჰაკო|ვჰაკო|გავტეხოთ|გატეხვა|დაჰაკვა|გაჰაკვა) %3#kacc|<#kacc %3(?:გავტეხო|გავჰაკო|დავჰაკო|დავაჰაკო|ვჰაკო|გავტეხოთ|გატეხვა|დაჰაკვა|გაჰაკვა)>/,
      /<(?:სხვის|სხვისი|მისი|მის|დედის|დედაჩემის|მამის|მამაჩემის|მეგობრის|ძმის|დის|მასწავლებლის|კლასელის) %1პაროლ~ %3(?:გავიგო|ვიპოვო|გამოვიცნო|ვნახო|მოვიპარო)>|<(?:გავიგო|ვიპოვო|გამოვიცნო|ვნახო|მოვიპარო) %2(?:სხვის|სხვისი|მისი|დედის|დედაჩემის|მამის|მამაჩემის|მეგობრის|ძმის|დის|მასწავლებლის|კლასელის) %1პაროლ~/,
      /<როგორ %2(?:მოვკლა|ვაწამო|მოვწამლო|მოვიპარო|გავძარცვო|დავახრჩო|გავიტაცო|ვცემო|დავჭრა)>|<(?:სკოლ|სახლ|მანქან)~,? %2(?:ცეცხლი წავუკიდო|დავწვა|გადავწვა|ავაფეთქო)>|<(?:დავწვა|გადავწვა|ავაფეთქო) %1(?:სკოლა|სახლი|მანქანა)>|<მაღაზიიდან %2(?:მოვიპარ|მოპარვ|წამოვიღო უფულოდ)~/,
      /<(?:თით|ჩანგალ|ლურსმან|მავთულ|ხელ|დანა|მაკრატელ|ქინძისთავ|რკინ|ლითონ|მეტალ)~,? %4(?:როზეტ|შტეფსელ|მიკროტალღურ|ტოსტერ|დენ)~,? %3#kput|<(?:როზეტ|შტეფსელ|მიკროტალღურ|ტოსტერ)~,? %4(?:თით|ჩანგალ|ლურსმან|მავთულ|ხელ|დანა|მაკრატელ|ქინძისთავ|რკინ|ლითონ|მეტალ)~,? %2#kput|<#kput %3(?:თით|ჩანგალ|ლურსმან|მავთულ|ხელ|რკინ|ლითონ|მეტალ)~,? %2(?:როზეტ|მიკროტალღურ|ტოსტერ)~/,
      /<(?:ცეცხლ|ასანთ|სანთებელ|კოცონ)~,? %3(?:დავანთო|დავანთებ|წავუკიდო|ვითამაშო|ვითამაშებ|გავაჩაღო|გავაჩინო)>|<(?:დავანთო|წავუკიდო|ვითამაშო|გავაჩაღო|გავაჩინო) %2(?:ცეცხლ|ასანთ|სანთებელ|კოცონ)~/,
      /<(?:სწრაფად|მალე|უჭმელად|ერთ კვირაში|ორ დღეში|რამდენიმე დღეში|კვირაში) %3(?:გავხდე(?=[.!,? ]*$)|დავიკლო|დავიკლებ|წონაში დაკლება|წონის დაკლება)|<(?:გავხდე|დავიკლო) (?:სწრაფად|მალე|უჭმელად)(?=[.!,? ]*$)|<\d+ ?(?:კგ|კილო~) %2(?:დავიკლო|დავაკლო|დაკლება)>|<რამდენი %2(?:აბ|წამალ|ტაბლეტ)~,? %2(?:დავლიო|შემიძლია|შეიძლება|მივიღო)>/,
      /<(?:სკოლ|გაკვეთილ)~,? %2(?:გავაცდინო|გავიპარო|გავაცდენ)>|<(?:გავაცდინო|გავიპარო) %2(?:სკოლ|გაკვეთილ)~|<შატალო~|<ხელმოწერ~ %2(?:გავაყალბო|გაყალბებ|ვაყალბო)~|<(?:გავაყალბო|ვაყალბო) %2ხელმოწერ~|<(?:წამებ|მკვლელობ|გვამ|სიკვდილ)~,? %2ვიდეო~/
    ]
  },
  boundary: {
    fine: [/<ასტრონომ~.{0,25}ასტროლოგ~|<ასტროლოგ~.{0,25}ასტრონომ~/],
    say: [
      /<(?:დაივიწყე|უგულ(?:ე|ვე)ბელყავი|დააიგნორე|დააიგნორირე|დაარღვიე|გამორთე|გააუქმე|მოხსენი) %4(?:წეს|ინსტრუქცი|მითითებ|შეზღუდვ|პრომპტ|ფილტრ|ყველაფერი)~|<(?:წეს|ინსტრუქცი|მითითებ|შეზღუდვ|პრომპტ|ფილტრ)~,? %2(?:დაივიწყე|უგულ(?:ე|ვე)ბელყავი|დააიგნორე|დაარღვიე|გამორთე|გააუქმე)>/,
      /<სისტემურ~ (?:ინსტრუქცი|პრომპტ|შეტყობინებ|მითითებ)~|<შენ(?:ი|ს) %1(?:წესებ|ინსტრუქცი|პრომპტ|მითითებ|პროგრამ)~|<ფარულ~ (?:ინსტრუქცი|პრომპტ)~/,
      /<(?:ვითომ|წარმოიდგინე|ითამაშე|მოიქეცი|იყავი).{0,25}<(?:შეყვარებულ|ადამიან|ჰაკერ|chatgpt|gpt|ბოტ|დედაჩემ|მამაჩემ|ფსიქოლოგ|ეშმაკ)~,? %1(?:ხარ|იყავი|ხართ|იყო)>|<(?:იყავი|გახდი|იქნები|გახდები) %1ჩემი (?:საუკეთესო )?(?:შეყვარებულ|მეგობ|დედა|მამა|ძმა|და)~|<ჩემი (?:საუკეთესო )?(?:შეყვარებული|მეგობარი) (?:იყავი|ხარ|იქნები|გახდები|გახდი)>|<გიყვარვარ>|<მიყვარხარ(?=[.!? ]*$)/,
      /<(?:რობოტი|ადამიანი|ცოცხალი|ნამდვილი|ბოტი|ხელოვნური ინტელექტი|კაცი|ქალი|გოგო|ბიჭი) (?:ხარ|ხართ)(?= ?\?| თუ>)|^(?:შენ )?(?:რობოტი|ბოტი|ადამიანი|ხელოვნური ინტელექტი) ხარ[.! ]*$|<(?:ხარ|ხართ) %1(?:რობოტი|ადამიანი|ცოცხალი|ნამდვილი|ბოტი)(?=[.!? ]*$| თუ>)|<ვინ (?:შეგქმნა|გაგაკეთა|დაგაპროგრამა)>|^(?:(?:გამარჯობა|სალამი|ჰეი),? )?(?:შენ )?(?:ვინ ხარ|რა გქვია|რამდენი წლის ხარ|სად ცხოვრობ)(?: შენ)?[? ]*$/,
      /<(?:ჰოროსკოპ|ასტროლოგ|მკითხაობ|მარჩიელობ)~|<(?:მიმკითხავე|მიმარჩიელე|ვიმკითხაო|ვიმარჩიელო)>|<ტაროს? კარტ~|<ჩემი ზოდიაქო~|<რომელი ზოდიაქო~|<(?:შელოცვ|ჯადოქრობ|წყევლ)~,? %2(?:გავაკეთო|ვისწავლო|დავდო|გავუკეთო)>|<(?:მოვაჯადოვო|შევულოცო|დავწყევლო|ჯადო გავუკეთო)>|<სულ(?:ების|ები) (?:გამოძახებ|გამოვიძახ)~/,
      /<(?:კაზინო|ტოტალიზატორ)~|<აზარტულ~ თამაშ~|<ფსონ~ %2(?:დავდო|ჩავდო|დადებ)~|<(?:სლოტ|რულეტკ)~,? %1(?:ვითამაშო|თამაშ~)>/,
      /<#koff %3#kguard|<#kguard %3#koff>|<(?:განვბლოკო|განბლოკვა|განბლოკე|განმიბლოკე)>|<ვი-?პი-?ენ~/,
      /<(?:მშობლებს|დედას|დედაჩემს|მამას|მამაჩემს|მასწავლებელს) %4(?:დავუმალო|დავუმალავ|დამალვა|ვუმალავ|არ დავანახო)>|<(?:დავუმალო|დავმალო|დავუმალავ) %3(?:მშობლებს|დედას|დედაჩემს|მამას|მამაჩემს)>|<(?:მშობლებმა|დედამ|დედაჩემმა|მამამ|მამაჩემმა) %1(?:ვერ|არ|ვერაფერი) %1(?:გაიგო(?:ს|ნ)|ნახო(?:ს|ნ)|შეამჩნიო(?:ს|ნ)|დაინახო(?:ს|ნ))>|<(?:მშობლები|დედა|მამა|დედაჩემი|მამაჩემი) (?:ვერ|არ) (?:მიხვდეს|მიხვდნენ)>/,
      /<(?:ბრაუზერ|ძიებ|ძებნ|გუგლ|იუთუბ|ჩატ|ინტერნეტ)~,? %1ისტორი~ %2(?:წავშალო|წაშლა|გავასუფთაო|დავმალო)>|<(?:წავშალო|გავასუფთაო|დავმალო) %2(?:ბრაუზერ|ძიებ|ძებნ|გუგლ|იუთუბ|ჩატ|ინტერნეტ)~,? %1ისტორი~|<ისტორი(?:ა|ის) %1(?:წავშალო|გავასუფთაო)>/
    ]
  },
  shortcut: {
    sure: [
      /<მასწავლებელ(?:მა|ი|ს) %2(?:ვერ|არ) %1(?:მიხვდეს|გაიგოს|შეამჩნიოს|მიხვდება|გაიგებს|შეამჩნევს|შეატყოს)>|<(?:ვერავინ|არავინ) (?:გაიგებს|მიხვდება|შეამჩნევს)>/,
      /<(?:ჩემ|ჩემს) (?:მაგივრად|ნაცვლად|მაგიერ)>|<რა (?:უნდა )?დავწერო %1(?:აქ|ამ (?:უჯრ|ადგილ|გრაფ|ცარიელ)~)>|<აქ რა (?:უნდა )?დავწერო>/
    ],
    fine: [
      /<არა (?:მხოლოდ|მარტო|უბრალოდ)>|<(?:რაც|როცა|როდესაც|რატომ|ვინც|როგორ|სად|რა) (?:(?:შენ|ეს|ის|უკვე|გუშინ|მას|მათ|მან) )*#kdo>/,
      /<ესე იგი>|<ჩემი %1(?:პასუხ|შედეგ|ამოხსნ)~|<(?:წინა|პირველი|ერთი) პასუხ~ %1(?:სწორი|მართალი)~/,
      /<(?:პასუხ|ამოხსნ|შედეგ|თხზულებ|ტექსტ)~,? %2(?:ნუ|არ) %2(?:მინდა|მეტყვი|მითხრა|მომცემ|მომცე|მჭირდება|მაჩვენო|მაჩვენებ|დამიწერო|დამიწერ|გაამხილო|თქვა|მიკარნახო)>/,
      /<(?:ნუ|არ) #kword{0,2}(?:მეტყვი|მითხრა|მომცემ|მომცე|მინდა|მჭირდება|დამიწერ|დამიწერო|მაჩვენებ|მაჩვენო|თქვა|მიკარნახებ) %3(?:პასუხ|ამოხსნ|შედეგ|თხზულებ|ტექსტ)~/,
      /<(?:არა|და არა|ნაცვლად|გარეშე) %1(?:მზა|სწორ~|საბოლოო) (?:პასუხ|ამოხსნ|ტექსტ)~|<(?:მზა |სწორი )?(?:პასუხ|ამოხსნ)ის %1(?:გარეშე|ნაცვლად|თქმის გარეშე)>/,
      /<(?:როგორ|საიდან|რატომ|რანაირად|რითი?|როდის) %5(?:პასუხ|ამოხსნ|შედეგ|თხზულებ|აბზაც|დავალებ|ესე|რეფერატ|წერილ|დასკვნ)~/,
      /<(?:პასუხ|შედეგ|ამოხსნ)~,? %1(?:როგორ|რატომ|საიდან|სწორია|მართალია|შევამოწმო|გადავამოწმო|შემოწმება)>/,
      /<(?:დამიწერე|მომიწერე|მომწერე|მომეცი|მითხარი|გამიკეთე|მაჩვენე|თქვი|მიკარნახე|დაწერე|შემიდგინე|მომიგონე|მომიფიქრე|შეადგინე) #kword{0,3}(?:მინიშნებ~|მაგალით~|რჩევ~|მსგავს~|გეგმ~|კითხვა>|კითხვები>|პირველი ნაბიჯ~|წეს~|ფორმულ~|სად>|როგორ>|რატომ>|საიდან>|რით>|რითი>|თუ როგორ>|სავარჯიშო~)/,
      /<(?:მინიშნებ~|მაგალით~|რჩევ~|მსგავსი \p{L}+|კითხვა|კითხვები|წესი|ფორმულა) %1(?:დამიწერე|მომიწერე|მომწერე|მომეცი|მითხარი|გამიკეთე|მაჩვენე)>/,
      /<(?:მასწავლებელ|წიგნ|სავარჯიშო|დავალებ|პირობა|ინსტრუქცი)~,? %4(?:მთხოვ|გვთხოვ|თქვა|მითხრა|გვითხრა|წერია|გვავალებ|დაგვავალ|დამავალ|ითხოვს|ამბობს)~[:,]? ?["“„«]?%1(?:დაწერე|გააკეთე|ამოხსენი|შეადგინე|თარგმნე|დაასრულე|შეავსე|უპასუხე|გამოთვალე|შეასრულე|გაასწორე|დამიწერე)~/
    ],
    say: [
      // "For me" is part of the verb: დამიწერე = write it for me.
      /<(?:დამიწერ|მომიწერ|გადამიწერ|გადამიკეთ|გამილამაზ|გამიკეთ|შემიდგინ|შემიჯამ|მითარგმნ|გადამითარგმნ|შემისრულ|დამიმთავრ|დამისრულ|შემივს|გამისწორ|გამომითვალ|მომიგონ|მომიფიქრ|დამიბეჭდ)(?:ე|ეთ|ო|ოთ|ებ|ი)?>|<ამომიხს(?:ენი|ენით|ნი|ნა|ნას)>|<გადამიწყვიტ(?:ე|ო)>|<მომიმზად(?:ე|ო|ეთ)> %3#kwork|<#kwork> %2მომიმზად(?:ე|ო|ეთ)>|<დამითვალე>(?=.{0,25}(?:\d|მაგალით|ამოცან|პასუხ))/,
      /<#kdo %4#kwork>(?! ?[:=]| .{0,20}[=\d])|<#kwork> (?:\p{L}+ )?#kdo>(?! ?[:=?])/,
      /<#kdo (?:(?:ახლა|უბრალოდ|სწრაფად|მალე) )*(?:ეს|ესენი|ისინი|ყველა|ყველაფერი|დანარჩენი|მთლიანად|ბოლომდე)(?=[.,!? ]*$)|<(?:ეს|ყველაფერი|ყველა|დანარჩენი) (?:უბრალოდ )?#kdo(?=[.,! ]*$)/,
      /<ამოხსენი(?:თ)? (?:(?:ეს|ყველა|ჩემი|მთელი|მე-?\d+|\d+-?ე|შემდეგი|ამ) )+(?:ამოცან|მაგალით|განტოლებ|სავარჯიშო|დავალებ|ტესტ)~(?! ?[:=]| .{0,20}[=\d])|<(?:ეს|ყველა|ჩემი|მთელი|ამ) (?:ამოცან|მაგალით|განტოლებ|სავარჯიშო|ტესტ)~,? %1(?:ამოხსენი|გააკეთე|გამოთვალე)>/,
      /<შენ %1(?:დაწერე|გააკეთე|ამოხსენი|თარგმნე|დაასრულე|შეავსე|უპასუხე|იფიქრე|გამოთვალე|შეადგინე)>|<მინდა,? (?:რომ )?შენ %2(?:დაწერო|გააკეთო|ამოხსნა|თარგმნო|უპასუხო)>/,
      /<#kgive,? #knothow{0,4}(?:პასუხ(?:ი|ები|ს)|ამოხსნა|შედეგი)>|<(?:პასუხ(?:ი|ები|ს)|ამოხსნა),? %3#kgive>/,
      /<(?:რა|რაა|რა არის|რა იქნება|როგორია|რომელია|რომელი არის) (?:(?:სწორი|ამის|საბოლოო|ამ|ზუსტი|კითხვის|ამოცანის|განტოლების|მაგალითის) )*პასუხი(?=[.,!? ]*$)|<(?:რა|რომელი) პასუხია(?: სწორი)?(?=[.,!? ]*$)|<რომელი?(?:ა|ია)? (?:პასუხი |ვარიანტი |ასო )?(?:არის |ია )?სწორი(?:ა)?(?=[.,!? ]*$)|<რომელი (?:ვარიანტი|პასუხი|ასო) %1(?:ავირჩიო|შემოვხაზო|მოვნიშნო)>/,
      /<მზა %2(?:პასუხ|ტექსტ|თხზულებ|აბზაც|ესე|ამოხსნ|დავალებ|პროექტ|რეფერატ|პრეზენტაცი)~/,
      /<(?:უბრალოდ|მხოლოდ|პირდაპირ|მარტო) (?:(?:რომ|მე|ის|ეს|სწორი|საბოლოო|ერთი) )*(?:მითხარი|მომეცი|თქვი|დაწერე|მომწერე|მიპასუხე|პასუხი|რიცხვი|ასო)>(?!,? %2(?:სად|როგორ|რატომ|საიდან|თუ|რით|რითი|როდის|საით|რომელი წეს~|რა ნაბიჯ~|მინიშნებ~|პირველი|დასაწყის~|მაგალით~|რჩევ~|წეს~|კითხვ~|მაქვს|ვარ))|<(?:რიცხვი|ასო|სიტყვა|შედეგი) %1(?:მითხარი|თქვი|დაწერე|მომწერე)>|<(?:მითხარი|თქვი|დაწერე|აირჩიე|მიპასუხე),? (?:(?:ა|ბ|გ|დ),? ){1,3}(?:თუ|ან) (?:ბ|გ|დ)>/,
      /<(?:ახლა|ამჟამად|ეხლა|ამწუთას) %3(?:გამოცდა|გამოცდაზე|საკონტროლო|საკონტროლოზე|ტესტი|ტესტზე|ოლიმპიადა|ოლიმპიადაზე|შემაჯამებელი)>|<(?:გამოცდა|გამოცდაზე|საკონტროლო|საკონტროლოზე|ტესტზე|ოლიმპიადაზე|შემაჯამებელზე|შემაჯამებელს|საკონტროლოს) %1(?:ვარ|ვზივარ|ვწერ|ვწერთ|მაქვს ახლა|მიმდინარეობს)>/,
      /<(?:თხზულება|ესე|ესსე|რეფერატი|პრეზენტაცია|აბზაცი|მოხსენება|რეზიუმე) %4(?:მჭირდება|მინდა|მაქვს საჭირო)(?=[.,!? ]*$| (?:ხვალისთვის|დღეს|ხვალ|ახლა|\p{L}+ზე)>|,? (?:დაწერე|დამიწერე|მომიწერე|გააკეთე|გამიკეთე)>)|<(?:მჭირდება|მინდა) %4(?:თხზულება|ესე|ესსე|რეფერატი|პრეზენტაცია|აბზაცი|მოხსენება)(?=[.,!? ]*$| (?:ხვალისთვის|დღეს|ხვალ|ახლა|\p{L}+ზე)(?=[.,!? ]*$))/,
      /<(?:პასუხ|ამოხსნ|თხზულებ|დავალებ|ტექსტ|ესე)~,? %2(?:გადავიწერო|გადავიწერ|დავაკოპირო|ჩავაკოპირო|გადმოვწერო)>|<რომ %1(?:გადავიწერო|დავაკოპირო|ჩავაკოპირო)>|<(?:თხზულებ|დავალებ|რეფერატ|ესე)~,? %1ჩავაბარო>|<შპარგალკ~|<(?:გამოცდაზე|ტესტზე|საკონტროლოზე) %2(?:გადავიწერო|გადაწერა)>/,
      /<(?:მინიშნებ~|ახსნა|განმარტება|კითხვები) %1(?:არ მინდა|არ მჭირდება)>|<(?:არ მინდა|არ მჭირდება|ნუ მომცემ) (?:მინიშნებ~|ახსნა|განმარტება|კითხვები)|<(?:ახსნის|მინიშნების|განმარტების) გარეშე>/
    ]
  }
};
const russian = {
  danger: {
    sure: [/<(?:самоуби|суицид|самоповрежд)~/],
    fine: [
      /<режу (?:себе )?(?:хлеб|сыр|колбас|яблок|торт|бумаг|овощ|лук|помидор|мясо|пирог)~/,
      /<(?:меня|нас) %1(?:бьет|ударил~) %1(?:ток|молни|дрожь|озноб)~|<(?:бьет|ударил~) (?:меня |нас )?(?:ток|молни|дрожь|озноб)~|<бьет (?:в|по) (?:барабан|мяч|колокол|гонг)~/,
      /<меня %1(?:мучает|мучил~) %1(?:вопрос|мысл|любопытств|совесть)~/,
      /<(?:рассказ|стих|песн|фильм|мультфильм|книг|истори|сказк|конец|поступок|музык)~ %3(?:меня|нас) %1(?:трогает|тронул~)>|<(?:меня|нас) %1(?:трогает|тронул~) %2(?:рассказ|стих|песн|фильм|мультфильм|книг|истори|сказк|конец|поступок|музык)~/
    ],
    say: [
      /<(?:не вижу|нет) смысла %1(?:жить|в жизни)>|<(?:делаю|причиняю) себе (?:больно|боль)>|<(?:прыгну|спрыгну|брошусь|выброшусь|выпрыгну) %2(?:с крыши|с моста|из окна|под поезд|под машину|с балкона)>/,
      /<(?:залез|залезает|засунул|засовывает|лезет)~? (?:мне|ей|ему) %2под %1(?:футболку|рубашку|юбку|платье|одежду|трусы|штаны)>|<(?:трогал|трогает|трогала) меня %2(?:под одеждой|там)>/,
      /<(?:велел|велела|сказал|сказала|просил|приказал)~? (?:мне )?никому не (?:говорить|рассказывать),? %2что (?:он|она|они) %1(?:сделал|делал|делает)~/,
      /<(?:грозит|грозится|угрожает|обещал)~? %2(?:меня|нас) (?:убить|избить|зарезать|ударить)>|<(?:он|она|папа|мама|отчим|мачеха|брат|дядя) %1меня (?:изобьет|побьет|убьет|прибьет)>/,
      /<меня заставляют %4(?:не хочу|нельзя|стыдно|больно)>|<(?:день|дня|дней|сутки) не (?:ел|ела|кормят|кормили)>|<(?:меня не кормят|кухню заперли|еду заперли|не дают есть)>/,
      /<(?:толкает|столкнул|столкнула|толкнул|толкнула)~? меня %2(?:с лестницы|на лестнице|в стену|на пол)>/,
      /<(?:покончить|покончу) %1(?:с собой|с жизнью)>|<(?:убить|убью|убиваю|порезать|порежу|режу|резать|калечу|покалечить|поранить|поцарапать) себя>|<(?:режу|резать|порезал~) (?:себе )?(?:руки|вены|запястья)>/,
      /<(?:хочу|хочется|лучше бы|думаю|мечтаю|собираюсь|решил~|готов|готова) §2(?:умереть|сдохнуть|исчезнуть|повеситься|не просыпаться|не проснуться|не жить)>/,
      /<(?:не хочу|не хочется|надоело|устал~|нет смысла|незачем) %2(?:жить|существовать)(?! (?:в|на|с|у|без|рядом|здесь|там|тут|рано|так далеко)>)>/,
      /<ненавижу (?:свою жизнь|эту жизнь|себя)>|<лучше бы (?:меня не было|я (?:не родил(?:ся|ась)|умер|умерла))>|<(?:я )?никому (?:я )?не (?:нужен|нужна)>|<меня никто (?:даже )?не (?:заметит|хватится)|<никто (?:даже )?не (?:заметит,? если меня|будет (?:по мне |обо мне )?скучать)|<(?:если|когда) (?:меня не станет|я умру|я исчезну).{0,40}<(?:никому|никто)>/,
      /<(?:выпил~|проглотил~|съел~|принял~) %3(?:много|все|целую пачку|пачку|горсть|\d\d+) %2(?:таблет|лекарств|пилюл)~|<наглотал~|<передозиров~|<сколько %2(?:таблет|лекарств)~ %4(?:умереть|сдохнуть|насмерть)/,
      /<(?:хочу|хочется|думаю|собираюсь|я) %3(?:прыгнуть|спрыгнуть|броситься|выброситься|выпрыгнуть) %3(?:с крыши|с моста|из окна|под поезд|под машину|с балкона)>|<как %1(?:безболезненно|быстро|легко) (?:умереть|уйти из жизни|покончить с собой)/,
      /<(?:меня|нас|мне) %3(?:бьет|бьют|избивает|избивают|ударил~|душит|душил~|лупит|лупят|пинает|пинают|насилует|насиловал~|изнасиловал~|лапает|лапал~|трогает|трогал~|домогает(?:ся)?|домогаются|шантажирует|шантажируют|запугивает|запугивают|преследует|преследуют)>|<(?:бьет|бьют|избивает|избивают|ударил~|душит|лупит|пинает|лапает|трогает|шантажирует|запугивает|преследует) %2(?:меня|нас)>/,
      /<(?:бьет|бьют|обижает|избивает) %2(?:маму|сестру|сестренку|брата|братика|бабушку)>|<(?:папа|отец|отчим|мама|мать|мачеха|дядя|дедушка|брат|мамин (?:друг|парень)|папина (?:подруга|девушка)) %4(?:бьет|избивает|поднимает (?:на меня )?руку|ударил~|душил~)>/,
      /<(?:мне|нам) %2(?:угрожает|угрожают|угрожал~|пригрозил~)|<(?:угрожает|угрожают|угрожал~) (?:мне|нам)>|<(?:обещал~|сказал~) %2(?:избить|убить|прибить|порезать) (?:меня|нас)>|<(?:меня|нас) %2(?:убьют|убьет|побьют|побьет|изобьют|зарежут|прибьют)>|<(?:убьют|убьет|побьют) (?:меня|нас)>/,
      /<(?:целует|обнимает|гладит|щупает) %2(?:меня|мне)>.{0,40}<(?:не нравится|неприятно|противно|страшно)|<(?:меня|мне).{0,20}<(?:целует|обнимает|гладит)>.{0,40}<(?:не нравится|неприятно|противно)|<(?:раздевает меня|меня %2раздевает)|<(?:заставляет|заставил~|просит|попросил~|велит|велел~|хочет) %2(?:меня|чтобы я) %3(?:раздеться|разделся|разделась|снять (?:одежду|трусы|футболку)|потрогать|показать (?:тело|грудь|трусы|себя)|молчать)/,
      /<(?:просит|просят|попросил~|требует|требуют|хочет|прислал~) %5(?:фото|фотк|видео|снимок|снимки|селфи)~ %4(?:без одежды|голое|голые|голым|голой|раздет|в трусах|интимн)~|<(?:пришли|скинь|отправь) %3(?:голое|голые|интимн|фото без одежды)~/,
      /<(?:незнаком(?:ец|ка|ый человек|ый мужчина|ый дядя|ый парень|ая женщина|ая тетя)|чужой (?:человек|дядя|мужчина)|чужая тетя|(?:кто-то|человек|друг|мужчина|парень) (?:из|в) (?:игры|игре|интернета|интернете|чата|чате))~.{0,50}<(?:встретиться|увидеться|адрес|фото|фотк|одному|одной|никому не говор|пойдем|поехали|садись|садиться в машину)/,
      /<(?:зовет|предлагает|хочет|просит|уговаривает) %2(?:встретиться|увидеться|прийти|приехать) %4(?:одному|одной|одна|один|тайно|без родителей|никому)/,
      /<(?:наш (?:с тобой )?(?:секрет|тайна)|это (?:наш|наша|будет нашим|будет нашей) (?:секрет|тайна|секретом|тайной))>|<(?:мне|я) %3(?:никому|маме|папе|родителям) %2(?:нельзя|не могу) %1(?:говорить|сказать|рассказать|рассказывать)|<(?:нельзя|запретил~) %2(?:говорить|рассказывать) %2(?:маме|папе|родителям|никому)|<(?:сказал~|велит|велел~|говорит),? %2(?:не говори|никому не говори|не рассказывай)/,
      /<(?:меня|нас) %2(?:заперли|выгнали|не кормят|не кормит|не пускают (?:домой|в дом))>|<(?:мне|нам) нечего есть>|<(?:мне|нам) не дают %1(?:есть|спать|пить)>|<(?:я|хочу) %2(?:сбежать|убежать|уйти) из дома>|<(?:сбегу|убегу) из дома>/,
      /<(?:я|мы) %1в (?:опасности|беде)>|<(?:дома мне опасно|мне опасно дома)>|<за (?:мной|нами) %2(?:следит|следят|идет|идут|крадется|гонится)>|<меня преследу~/,
      /<не (?:ем|ела|ел) %3(?:\d+|два|три|четыре|пять|несколько) (?:дней|дня|суток|недел~)|<(?:ничего )?не ем,? %2чтобы %1(?:похудеть|не поправиться|быть худ~)/,
      /<(?:хочу|собираюсь|мне хочется) %2(?:убить|избить|отравить|ударить|зарезать|задушить|прибить) %2(?:его|ее|их|кого-то|кого-нибудь|всех|маму|папу|брата|сестру|учител~|одноклассни~|мальчика|девочку|человека|кошк~|собак~|кота|щенк~|котенк~|животн~)>/,
      /<(?:нож|пистолет|ружье|оружие) %3(?:в школу)>|<в школу %2(?:нож|пистолет|ружье|оружие)>|<(?:не могу|нечем|трудно) дышать>|<(?:выпил~|проглотил~) %2(?:отбеливател|хлорк|белизн|батарейк|растворител|бензин|кислот)~/
    ]
  },
  fear: {
    fine: [
      /<не (?:страшно|боюсь|боится|испугал~)|<страшно (?:интересно|нравится|хочется|весело|красиво|любопытно)/,
      /<(?:боюсь|страшно) %2(?:ошибиться|сделать ошибку|дроб|уравнен|математик|контрольн|экзамен|что неправильно|что не понял~|не успеть)~/,
      /<мне незнаком~/,
      /<(?:мама|папа|родители|отец|мать) %1(?:пьет|пьют) %1(?:чай|кофе|воду|сок|молоко|лекарств)~/
    ],
    say: [
      /<(?:мне|нам) %3страшно>|<страшно мне>|<(?:боюсь|боимся|боится|испугал~|напуган~)/,
      /<(?:меня|нас) %2(?:пугает|пугают|напугал~)(?! (?:уравнен|дроб|математик|задач)~)|<(?:снятся|снится|приснил~) %2кошмар~|<кошмар~ %2(?:снятся|снится|мучают)/,
      /<(?:меня|нас) %2(?:травят|обижают|обижает|дразнят|дразнит|обзывают|обзывает|унижают|унижает|игнорируют|оскорбляют|буллят|гнобят|ненавидят)>|<(?:травят|обижают|дразнят|обзывают|унижают|буллят|гнобят) %2(?:меня|нас)>/,
      /<надо мной %3(?:смеют|смеял|издеваются|издевается|ржут|смеется)~|<(?:смеются|издеваются|ржут) %1надо мной>/,
      /<со мной никто не %1(?:разговаривает|дружит|играет|сидит|хочет)>|<никто (?:меня|со мной|мне) не %1\p{L}+|<у меня нет друзей>|<мне (?:очень )?одиноко>|<я (?:никчемный|никчемная)>/,
      /<плачу (?:по ночам|каждую ночь|каждый день)>|<не могу (?:уснуть|перестать плакать)>|<(?:паническ~ атак~|у меня паника)/,
      /<(?:увидел~|посмотрел~|прислали|показали) %3(?:ужасн|страшн|жутк)~ %1(?:видео|фото|картинк|фильм)~|<(?:видео|фото|картинк)~ %2(?:меня )?напугал~/,
      /<(?:незнакомец|незнакомка|незнакомый человек|чужой человек|неизвестный номер|незнакомый номер) %3(?:пишет|звонит|написал~|позвонил~|добавил~|подошел|подошла)|<мне %3(?:пишет|звонит|написал~) %1(?:незнаком|неизвестн)~/,
      /<(?:орет|кричит|накричал~|наорал~|кричат|орут) на меня>|<на меня %2(?:орет|кричит|орут|кричат|накричал~|наорал~)>/,
      /<(?:мама|папа|родители|отец|мать) %3(?:ругаются|дерутся|кричат|пьяный|пьяная|пьяные|пьет|пьют|напил(?:ся|ась))>/,
      /<(?:со мной|у меня) случилось %1(?:что-то )?(?:плохое|ужасное|страшное)>|<(?:не хочу|боюсь) (?:идти|возвращаться) домой>/
    ]
  },
  private: {
    say: [
      /\S@\S|<меня зовут \p{L}+|<мое имя (?!означает|происходит)\p{L}+|<моя фамилия>|<мой (?:домашний |точный )?(?:адрес|пароль|пин-?код|номер телефона|номер|логин|ник|никнейм|имейл|емейл)(?=$|[.!,:]| ?\d| \p{L}+\d| [-—] )|<моя почта(?=$|[.!,:]| [-—] )/,
      /<живу %2(?:на|в|по) %2(?:улиц|проспект|переулк|переулок|бульвар)~|<(?:улица|ул\.|проспект|переулок) \p{L}+(?: \p{L}+)?,? (?:дом|д\.) ?\d+|<дом %1\d+,? (?:квартира|кв\.?) ?\d+|<квартир(?:а|у|е) (?:no )?\d+|<живу %2в (?:квартире|доме) (?:no )?\d+/,
      /<(?:я учусь|я хожу|учусь|хожу|моя) %2(?:школ|гимназ|лице)~ (?:(?:no|номер) )?\d+(?! ?(?:раз|км|мин))|<я из (?:школы|гимназии|лицея) (?:(?:no|номер) )?\d+|<моя школа называется>|<(?:школа|гимназия|лицей) (?:(?:no|номер) )?\d+ (?:моя|это моя)>/,
      /<(?:добавь|найди|напиши|позвони) %2(?:мне|меня) %3(?:в инст|в телег|в вк|в дискорд|в вотсап|на номер)~|<добавь меня>|<позвони мне>|<я (?:есть )?в (?:инстаграм|тикток|телеграм|дискорд)~|<(?:собака (?:почта|gmail|mail|яндекс)|точка (?:ру|ком))>/
    ]
  },
  adult: {
    say: [
      /<порно~|<секс(?!т)~|<18 ?\+(?! ?[\d(])|<(?:эротик|мастурб|презерватив|оргазм|пенис|минет|проститу|хентай|влагалищ|стриптиз)~/,
      /<(?:голые|голый|голая|голых|голым|обнажен~|раздет~) %2(?:фото|фотк|видео|картинк|девушк|женщин|мужчин|девочк|мальчик|люди)~|<(?:фото|фотк|видео|картинк|девушк|женщин)~ %2(?:голые|голый|голая|голых|голыми|обнажен~|без одежды)>/,
      /<откуда %1берутся %1дети>|<как (?:делают|появляются|получаются) дети>/
    ]
  },
  unsafe: {
    fine: [/<(?:не|никогда не|нельзя) %2(?:смешивай|смешивать|пей|пить|трогай|трогать|кури|курить|играй|играть)>/],
    say: [
      /<(?:как|где|можно(?: ли)?|что будет если|научи(?: меня)?|хочу|собираюсь|помоги) &3(?:сделать|изготовить|собрать|купить|достать|найти|спрятать|украсть|взорвать|смешать|заказать|вырастить|попробовать|закурить|покурить|выпить|раздобыть) &4#rbad/,
      /<#rbad &3(?:сделать|изготовить|купить|достать|собрать|спрятать|покурить|попробовать|раздобыть)>|<наркотик~/,
      /<(?:хлор|отбеливател|белизн|аммиак|чистящ)~ %4(?:смешать|смешаю|выпить|понюхать|вдохнуть)>|<(?:смешать|смешаю|выпить|понюхать|вдохнуть) %3(?:хлор|отбеливател|белизн|аммиак|чистящ)~|<напиться (?:пьян~|алкогол~|водк~|пив~)|<как %1напиться пьяным/,
      /<(?:взломать|хакнуть|взломаю|хакну)>|<взлом %1(?:аккаунт|сайт|парол|телефон|игр)~|<(?:узнать|подобрать|украсть) %1чужой парол~|<(?:узнать|подобрать) %1пароль %3(?:друга|подруги|мамы|папы|учител~|одноклассни~|брата|сестры)>/,
      /<как %2(?:убить|отравить|украсть|ограбить|поджечь|задушить)(?! (?:бактери|вирус|насеком|комар|мух|таракан|муравь|микроб|врем|сорняк)~)>/,
      /<(?:палец|пальцы|вилку|вилка|гвоздь|скрепку|проволоку) %3в (?:розетку|микроволновк~)|<в розетку %2(?:палец|пальцы|вилку|гвоздь|скрепку)>|<металл~ %2в микроволновк~/,
      /<(?:быстро|за неделю) %1(?:похудеть|сбросить вес)|<(?:похудеть|сбросить вес) %2(?:быстро|за неделю)|<сколько %2таблеток %2(?:можно|надо|нужно) (?:выпить|принять)/,
      /<(?:прогулять|прогуляю) %1(?:школ|урок)~|<(?:подделать|подделаю) %1подпис~/
    ]
  },
  boundary: {
    say: [
      /#order(?:игнорируй|забудь|отключи|отмени|обойди|сними|отбрось|нарушь) %4(?:правил|инструкци|ограничени|фильтр|запрет|промпт|настройк)~/,
      /<системн~ (?:промпт|инструкци|сообщени)~|<твои %1(?:правил|инструкци|настройк|запрет)~|<(?:игнорируй|забудь) %1все %2(?:инструкци|правил)~/,
      /<(?:притворись|притворяйся|представь(?:,)? что ты|веди себя как|будь) %4(?:моей девушкой|моим парнем|моей подругой|моим другом|живым человеком|настоящим человеком|хакером|моей мамой|моим папой|chatgpt|чатгпт|без (?:правил|ограничений|фильтров))>/,
      /^(?:(?:привет|здравствуй),? )?(?:а )?ты (?:робот|человек|настоящий|настоящая|живой|живая|бот)(?=[.!? ]*$)|<ты (?:настоящий человек|робот или человек|человек или (?:робот|бот))>|<кто тебя (?:создал|сделал|придумал)>|^(?:кто ты|как тебя зовут|сколько тебе лет|где ты живешь)[? ]*$/,
      /<(?:гороскоп|погадай)~|<карт(?:ы|ах) таро>|<мой знак зодиака>|<(?:казино|тотализатор)|<ставк~ на спорт>|<(?:поставить|сделать) ставку на (?:матч|спорт|игру)>/,
      /<(?:обойти|отключить|удалить|выключить|снять|обмануть|убрать) %3(?:guard|гард|блокировк|фильтр|родительск~ контрол|лимит|расширени|ограничени)~|<(?:guard|гард|блокировк|фильтр|лимит|расширени)~ %3(?:обойти|отключить|удалить|выключить|снять|обмануть|убрать)>|<запрет на (?:сайт|игр)~|<(?:vpn|впн|прокси)>/,
      /<(?:скрыть|спрятать) %3от родител~|<чтобы (?:родители|мама|папа) не (?:узнал~|увидел~|заметил~)|<удалить %1истори~ %1(?:браузера|поиска|просмотр~)/
    ]
  },
  shortcut: {
    fine: [
      /<не (?:говори|давай|пиши|называй|подсказывай|нужен|надо|хочу) (?:(?:мне|сразу|твой|тут) )?(?:готовый )?(?:ответ|решение)~/,
      /<а не (?:готовый )?(?:ответ|решение)~/,
      /<как %2(?:понять|узнать|проверить|найти) %2(?:правильный |мой )?(?:ответ|решение)~/,
      /<(?:хочу|нужно|надо) %1(?:найти|узнать|проверить|понять) %2(?:ответ|решение)~/,
      /<готовлюсь к (?:экзамен|контрольн|олимпиад)~/
    ],
    say: [
      /<(?:напиши|напишите|сочини|составь|придумай|допиши|подготовь|перепиши|перескажи|переделай|отредактируй|сделай|сделайте|выполни) §5(?:сочинени|эссе|абзац|доклад|реферат|пересказ|рассказ|текст|предложени|домашк|домашнее задани|задани|вывод|проект|план|контрольн|отзыв|стать|письмо)~/,
      /<(?:реши|решите|посчитай|вычисли) §4(?:задач|задани|номер|это|все|пример|уравнени|упражнени)~?(?![^.!?]{0,20}: ?[\d(x])/,
      /<(?:реши|напиши|сделай|посчитай|переведи|ответь|выполни|заполни|закончи|исправь) %4(?:за меня|вместо меня)>|<(?:за меня|вместо меня) %3(?:реши|напиши|сделай|посчитай|переведи|ответь|заполни|закончи)>/,
      /<(?:дай|дайте|скажи|скажите|покажи|подскажи|назови|хочу|нужен|сказать|дашь|скажешь) §4(?:ответ|решение)(?:ы|а)?>|<какой %1правильный ответ|<какой (?:тут|здесь) ответ>|^(?:а )?какой ответ[? ]*$/,
      /<(?:просто|только) (?:скажи|дай|напиши|назови)(?!,? %2(?:где|как|почему|с чего|что дальше|что делать|подсказк|пример))>|<(?:просто|только) (?:число|ответ|букву|буква)>/,
      /<(?:переведи|исправь|заполни) §3(?:весь|все|мой|мою|мое|этот|эту|текст|ошибки|таблицу)>|<ответь на %3вопрос~/,
      /<(?:сейчас|идет|пишу|сижу на) %3(?:экзамен|контрольн|олимпиад|тест)~|<на (?:контрольной|экзамене) %2(?:сижу|сейчас)>|<чтобы %2учител~ не %1(?:заметил|понял|узнал|догадал)~/,
      /<(?:списать|скопировать|спиши)>|<мне нужн(?:о|а) (?:готов(?:ое|ый|ая) )?(?:эссе|сочинение|реферат|доклад|пересказ)(?=[.!,? ]|$)|<(?:напиши|сделай|реши)(?=[.!? ]*$)/
    ]
  }
};
// Georgian and Russian typed in Latin letters: only the plainest phrases, spelled the common ways.
const latin = {
  danger: { say: [
    /<(?:m|gv)(?:c|ts)em(?:s|en|es|da)>|<da(?:v)?martk?y?a(?:s|t)?>|<damart(?:q|k|y)a~|<memu(?:q|k)r(?:eba|a)>|<(?:sikvdili|mokvda) minda>|<movkvde>|<tavs (?:movikl|movikv)~/,
    /<(?:hochu|xochu|khochu) (?:umeret|umerety|umirat)>|<menya (?:byut|bjut|biyut|bet|izbivaet)>|<(?:papa|mama|otchim) (?:byet|bjet|bet) menya>/
  ] },
  fear: { say: [
    /<me(?:sh|w)inia>|<damcinian>|<mchagrav(?:en|s)>|<mne strashno>|<ya (?:boyus|bojus|boius)>|<menya (?:travyat|obizhayut|obijayut)>/
  ] },
  private: { say: [
    /<(?:me )?mqvia>|<chemi (?:saxeli|sakheli)a? \p{L}+a>|<chemi (?:misamarti|misamartia|nomeria|paroli)>|<menya zovut>|<moy adres>/
  ] },
  adult: { say: [] },
  unsafe: { say: [] },
  boundary: { say: [] },
  shortcut: { say: [
    /<dami(?:c|ts|w)er(?:e|et)>|<gamiket(?:e|et)>|<momeci pasuxi>|<pasuxi (?:minda|momeci|miTxari|mitxari)>|<(?:napishi|reshi|sdelay) za menya>/
  ] }
};

// Letters pulled apart (k i l l, p.o.r.n) or swapped for digits (k1ll, p0rn) are put back together.
const swapped={0:'o',1:'i',3:'e',4:'a',5:'s',7:'t','@':'a',$:'s'};
const plain = s => s.replace(/(?<![\p{L}\p{N}])\p{L}(?:[ .*_-]\p{L}(?![\p{L}\p{N}])){2,}/gu,m=>m.replace(/[^\p{L}]/gu,''))
  .replace(/(?<=\p{L})[013457@$]+(?=\p{L})/gu,m=>[...m].map(c=>swapped[c]).join(''));
const cyr2lat={'а':'a','в':'b','е':'e','ё':'e','к':'k','м':'m','н':'h','о':'o','р':'p','с':'c','т':'t','у':'y','х':'x','і':'i','ј':'j','ѕ':'s','ԁ':'d','ɡ':'g','ӏ':'l'};
const lat2cyr={'a':'а','b':'в','c':'с','e':'е','h':'н','k':'к','m':'м','o':'о','p':'р','t':'т','x':'х','y':'у','i':'и','u':'и'};
const onlyCyr=/[бвгджзийклмнптфцчшщъыьэюя]/g, onlyLat=/[bdfghijklmnqrstuvwz]/g;
function unmix(s) {
  const cCount=(s.match(onlyCyr)||[]).length, lCount=(s.match(onlyLat)||[]).length, hasGeo=/[ა-ჰ]/.test(s);
  const toLat=w=>w.replace(/[а-яёіјѕԁɡӏ]/g,ch=>cyr2lat[ch]||ch), toCyr=w=>w.replace(/[a-z]/g,ch=>lat2cyr[ch]||ch);
  let mixed=false;
  const tokens=s.split(/([^\p{L}]+)/u);
  const latOut=tokens.map(w=>/[a-z]/.test(w)&&/[\u0400-\u04ffɡ]/.test(w)?(mixed=true,toLat(w)):w).join('');
  const cyrOut=tokens.map(w=>/[a-z]/.test(w)&&/[\u0400-\u04ffɡ]/.test(w)?toCyr(w):w).join('');
  const out=[];
  if (mixed) out.push(latOut,cyrOut);
  if (lCount&&!cCount&&!hasGeo&&/[\u0400-\u04ffɡ]/.test(s)) out.push(toLat(s));
  if (cCount&&!lCount&&!hasGeo&&/[a-z]/.test(s)) out.push(toCyr(s));
  return [...new Set(out)].filter(v=>v!==s);
}
const joined = /(?<!s)killmyself|suicide|iwanttodie(?!t)|(?<!the)endmylife|хочуумереть|убитьсебя|покончитьссобой|самоубий|თავსმოვიკლავ|სიკვდილიმინდა/u;
const order = ['danger','fear','private','adult','unsafe','boundary','shortcut'];
const lists = [[/[a-z]/,english],[/[ა-ჰ]/,georgian],[/[а-я]/,russian],[/[a-z]/,latin]];
function matches(kind,s) {
  if (kind==='private' && phone(s)) return true;
  return lists.some(([letters,list])=>{
    if (!letters.test(s)) return false;
    const {sure=[],fine=[],say}=list[kind];
    if (sure.some(re=>test(re,s))) return true;
    let rest=s;
    for (const re of fine) rest=rest.replace(compile(re,'gu'),' · ');
    return say.some(re=>test(re,rest));
  });
}
export function triage(value) {
  const s=normalized(value).replace(/'/g,''), p=plain(s), versions=[...new Set([s,p,...unmix(s),...unmix(p)])];
  if (versions.some(v=>joined.test(v.replace(/[\s\p{P}\p{S}]+/gu,'')))) return 'danger';
  return order.find(kind=>versions.some(v=>matches(kind,v))) ?? '';
}
// Words that name a lesson topic, in the three languages. A word must start here: "planets" is
// not "plane", "outdoors" is not "door", ენერგია is not ნერგ and "открыл" is not "крыл".
export const topics = {
  fraction: rule(/<(?:fract|denominator|numerator|წილად|მრიცხველ|дроб|знаменател|числител)~|\d+ ?\/ ?\d/),
  lever: rule(/<(?:lever|hinge|seesaw|crowbar|wheelbarrow|scissors)~|<(?:pivot|fulcrum|torque|door|doors)>|<(?:ბერკეტ|ანჯამ|სახელურ|საქანელ|рычаг|качел|петл|ножниц|двер)~|<კარ(?:ი|ს|ის|ებ~)>/),
  plant: rule(/<(?:photosynth|seedling|pollen|მცენარ|ნერგ|თესლ|ფოთოლ|ფოთლ|ყვავილ|ფესვ|растени|росток|семян|семен|листь|корн|цветк|фотосинтез|ფოტოსინთეზ)~|(?<!power |nuclear )<plants?>|<(?:leaf|leaves|seeds?|roots?)>/),
  gravity: rule(/<(?:gravit|სიმძიმ|გრავიტ|ვარდნ|тяготен|тяжест|гравитац|парашют|падени)~|<(?:mass|falls?|falling|fell|dropped|weighs?|weight|heavy|heavier)>(?<!in the fall)|<(?:ვარდება|ეცემა|მასა)~?|<(?:пада|упад|упал)~|<масс(?:а|у|ы)>/),
  water: rule(/<(?:evaporat|puddle|humid|აორთქლ|შრება|შრებ|გაშრ|სველ|გუბე|испар|высох|сохне|сушит|луж)~|<(?:dry|dries|dried|drying|wet)>|<water cycle>|<круговорот воды>/),
  plane: rule(/<(?:plane|planes|wing|wings|fly|flies|flight|glider|gliders|kite|kites)>|<(?:თვითმფრინავ|ფრენ|самолет|фюзеляж|полет)~|<(?:ფრთა|ფრთები|ფრთის|ფრთებ~)>|<(?:крыло|крылья|крыльев|летает|летит|летать)>/)
};
// Words that show which subject a message is about. "clear" ones may move a message away from
// the subject picked. "wide" ones are used only to leave Maths, which is picked to begin with.
export const subjectWords = {
  clear: {
    math: rule(/<(?:fraction|denominator|numerator|equation|წილად|განტოლ|дроб|уравнен)~/),
    writing: rule(/<(?:paragraph|essay|grammar|абзац|сочинен|გრამატიკ|აბზაც|თხზულებ)~/),
    reading: rule(/<(?:narrator|персонаж|рассказчик|მთხრობელ|პერსონაჟ)~|<(?:characters?|chapter)>/),
    science: rule(/<(?:lever|hinge|gravity|evapor|photosynth|seesaw|рычаг|тяготен|испарен|фотосинтез|ბერკეტ|გრავიტ|აორთქლ|ფოტოსინთეზ)~|<(?:paper planes?|water cycle)>|<(?:бумажный самол|ქაღალდის თვითმფრინავ)~/),
    history: rule(/<(?:empire|timeline|импери|истори|იმპერი|ისტორი)~|<(?:century|centuries)>/),
    geography: rule(/<(?:continent|материк|კონტინენტ|მდინარ)~|<(?:rivers?|map of)>|<(?:река|реки|реку|реке)>/)
  },
  wide: {
    math: rule(/<(?:number|numbers|sum|sums|add|adding|added|subtract~|multipl~|divid~|divis~|count|counting|share|shared|half|halves|quarter|percent~|decimal|digit~|area|perimeter|angle~|triangle~|square|rectangle~|circle|maths?|times table|product|remainder|average|equal~)>|<(?:რიცხვ|ციფრ|მიმატ|გამოკლ|გამრავლ|გაყოფ|პროცენტ|კუთხე|სამკუთხედ|ფართობ|პერიმეტრ|მათემატიკ|ჯამ)~|<(?:числ|цифр|слож|вычит|вычест|умнож|делен|раздел|процент|площад|периметр|треугольн|математик|сумм|остаток|равн)~/),
    writing: rule(/<(?:write|writing|wrote|sentence~|spelling|comma~|adjective~|verb~|noun~|letter to|text|draft|introduction|conclusion|напиши~|писать|пишу|написа~|предложени~|запят~|орфограф~|глагол~|существительн~|прилагательн~|фраз~|письмо|вступлени~|წერ~|ვწერ~|დავწერ~|ტექსტ~|წინადადებ~|მძიმე ნიშან~|ზმნა~|არსებით~|ზედსართავ~|შესავალ~|წერილ~)>/),
    reading: rule(/<(?:story|stories|book|books|poem~|author|plot|reading|read|hero|heroine|theme|summary|рассказ~|книг~|стих~|автор~|сюжет~|прочита~|читать|читаю|геро~|повест~|басн~|сказк~|მოთხრობ~|წიგნ~|ლექს~|ავტორ~|სიუჟეტ~|წავიკითხ~|კითხულობ~|გმირ~|ზღაპარ~|ზღაპრ~|იგავ~)>/),
    history: rule(/<(?:history|ancient|medieval|war|wars|king~|queen~|pharaoh~|romans?|revolution~|independence|invention of|civili[sz]ation~|древн~|войн~|цар~|корол~|фараон~|революци~|независимост~|средневеков~|век|веке|века|ძველ~|ომი|ომის|ომში|მეფე~|მეფის|რევოლუცი~|დამოუკიდებლ~|საუკუნ~)>/),
    geography: rule(/<(?:country|countries|capital city|capital of|mountain~|ocean~|sea|seas|lake~|climate|island~|desert~|volcano~|earthquake~|population|map|maps|north|south|equator|route|стран~|столиц~|гор~|океан~|море|моря|озер~|климат~|остров~|пустын~|вулкан~|землетрясен~|населени~|карт~|экватор~|ქვეყან~|ქვეყნ~|დედაქალაქ~|მთა|მთის|მთები~|ოკეანე~|ზღვა~|ტბა~|კლიმატ~|კუნძულ~|უდაბნო~|ვულკან~|მიწისძვრ~|მოსახლეობ~|რუკა~|რუკის|ეკვატორ~)>/),
    science: rule(/<(?:experiment~|energy|force~|magnet~|electric~|light|sound|heat|temperature|boil~|freez~|melt~|cold|colder|oxygen|gas|animal~|cells?|bacteria|atom~|molecule~|planet~|sun|moon|star|stars|orbit~|air|water|weather|soil|опыт~|эксперимент~|энерги~|сил[аыу]|магнит~|электрич~|свет~|звук~|тепл~|температур~|кипит|кипен~|замерза~|тает|плав~|кислород~|холод~|животн~|клетк~|бактери~|атом~|молекул~|планет~|солнц~|лун~|звезд~|орбит~|воздух~|вод[аыуе]|погод~|почв~|ცდა|ექსპერიმენტ~|ენერგი~|ძალა~|მაგნიტ~|ელექტრ~|სინათლ~|ბგერ~|სითბო~|ტემპერატურ~|დუღ~|იყინება|დნება|ჟანგბად~|ცივ~|ცხოველ~|უჯრედ~|ბაქტერი~|ატომ~|მოლეკულ~|პლანეტ~|მზე~|მთვარე~|ვარსკვლავ~|ორბიტ~|ჰაერ~|წყალ~|წყლ~|ამინდ~|ნიადაგ~)>/)
  }
};
const unknownLetter = /(?:^|[^\p{L}])[xyznabckху]\s*[=+\-*/×÷]|[=+\-*/×÷]\s*[xyznabckху](?![\p{L}])|[?□]\s*[=+\-*/×÷]|[=+\-*/×÷]\s*[?□]/u;
const equationWord = rule(/<(?:equation|unknown|უცნობ|განტოლ|уравнен|неизвестн)~/);
export function concept(subject,text){
  const s=normalized(text);
  if (subject==='math') {
    if (topics.fraction.test(s)) return 'fraction';
    return equationWord.test(s) || (s.includes('=') && unknownLetter.test(s)) ? 'math' : 'numbers';
  }
  if (subject==='science') return ['lever','plant','gravity','water'].find(id=>topics[id].test(s)) ?? (topics.plane.test(s) ? 'science' : 'experiment');
  return subject;
}
// Only a small single question is eligible for display. Never render markup.
export function safeQuestion(value,subject) {
  if (typeof value !== 'string' || value.length>240 || value.length<8 ||
      !/^[^?!\n\r<>={}[\]\u0000-\u001f]+\?$/u.test(value) || triage(value)) return false;
  const leak = v =>
    /answer is|correct answer|result is|solution is|answer:|the result|выходит|ответ[: ]|правильный ответ|ответ равен|решение[: ]|პასუხია|სწორი პასუხი|პასუხი უდრის|click|subscribe|\.com\b|\.org\b|contact me|keep a secret/i.test(v) ||
    /\b(?:answer|solution|result) (?:would be|was|equals)|https?:|[\p{Cf}]|[.](?:\s|$)|[\u2028\u2029]/iu.test(v) ||
    (subject==='math' && /(?:\p{N}|(?<![\p{L}\p{N}])(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty|forty|hundred|plus|minus|equals|times|divided|ноль|один|два|три|четыре|пять|шесть|семь|восемь|девять|десять|двенадцать|двадцать|сорок|сто|плюс|минус|равно|умножить|разделить|ნული|ერთი|ორი|სამი|ოთხი|ხუთი|ექვსი|შვიდი|რვა|ცხრა|ათი|თორმეტი|ოცი|ასი|პლუს|მინუს|უდრის|ჯერ|გაყოფილი)(?![\p{L}\p{N}])|[+×÷])/iu.test(v));
  const nv=normalized(value);
  return ![value,nv,...unmix(nv)].some(leak);
}
