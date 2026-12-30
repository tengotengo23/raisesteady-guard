// The model never calculates or sees a child's numbers. This parser accepts
// only a single operation, two small whole numbers and an optional question.
const pair=/^(?:(?:what is|how much is|calculate|сколько будет|вычисли|რამდენია|გამოთვალე)\s+)?(0|[1-9]\d{0,2})\s*(\+|-|−|×|x|\*|\/|÷|plus|minus|times|divided by|плюс|минус|умножить на|разделить на|პლუს|მინუს|გამრავლებული|გაყოფილი)\s*(0|[1-9]\d{0,2})\s*(?:=\s*)?\??$/u;
const synonyms=[['+','plus','плюс','პლუს'],['−','-','minus','минус','მინუს'],['×','x','*','times','умножить на','გამრავლებული'],['÷','/','divided by','разделить на','გაყოფილი']];
const tips=[
 ['Add the two amounts.','შეკრიბე ეს ორი რიცხვი.','Сложи эти два числа.'],
 ['Find the difference.','იპოვე სხვაობა.','Найди разность.'],
 ['Count equal groups.','დათვალე, სულ რამდენი საგანია ტოლ ჯგუფებში.','Посчитай предметы в равных группах.'],
 ['Share equally.','გაანაწილე თანაბრად.','Раздели поровну.']
];
const check=['Check by reversing the operation.','შეამოწმე შებრუნებული მოქმედებით.','Проверь обратным действием.'];
const zero=['Division by zero is undefined. Try a positive divisor.','ნულზე გაყოფა არ შეიძლება. გამყოფად დადებითი რიცხვი აირჩიე.','На ноль делить нельзя. Выбери положительный делитель.'];
const rem=['remainder','ნაშთი','остаток'];
export function parseSum(text){
 if(!text||text.length>72||/[\p{Cf}\p{Cc}]/u.test(text))return null;
 const m=pair.exec(text.trim().toLowerCase());
 if(!m)return null;
 return {a:Number(m[1]),b:Number(m[3]),op:synonyms.findIndex(row=>row.includes(m[2]))};
}
export function solve(sum,at,band){
 const {a,b,op}=sum;
 if(![a,b].every(v=>Number.isInteger(v)&&v>=0&&v<=999)||!synonyms[op]||!['6-8','9-12','13-15','16-17'].includes(band))return null;
 if(band==='6-8'&&(a>100||b>100||(op===1&&a<b)||(op===2&&Math.max(a,b)>10)||(op===3&&b>10)))return null;
 if(op===3&&b===0)return {question:a+' ÷ 0',answer:zero[at]};
 const result=[a+b,a-b,a*b,Math.floor(a/b)][op];
 const extra=op===3?a%b:0;
 const heading=a+' '+synonyms[op][0]+' '+b+' = '+result+(extra?', '+rem[at]+' '+extra:'');
 const inverse=[result+' − '+b+' = '+a,result+' + '+b+' = '+a,
  b===0?null:result+' ÷ '+b+' = '+a,result+' × '+b+(extra?' + '+extra:'')+' = '+a][op];
 const reason=inverse?tips[op][at]+' '+check[at]+' '+inverse+'.':
  ['A group with no objects contributes zero.','ცარიელ ჯგუფში არცერთი საგანი არ არის.','В пустой группе нет ни одного предмета.'][at];
 return {question:heading,answer:reason};
}
