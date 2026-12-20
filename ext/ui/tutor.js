// The device chooses support from local evidence. Only authored teaching
// prompts can reach the page. Numbers, mistakes and scratch work stay here.
import { homeworkPair } from './learn-data.js';

export const skills = { '3-5':'count', '6-8':'subtract', '9-12':'groups', '13-15':'brackets', '16-17':'equation' };

function groupTask(a,b,total,split) {
  const [step,problem] = homeworkPair(a,b,total);
  step.mistake = x => x === total + b ? 'inverse' : 'loose';
  problem.mistake = x => x === total - b ? 'share' : x * a === total ? 'loose' : 'substitute';
  if (!split) delete problem.instruction;
  if (a <= 9) {
    const picture = Array(a).fill('□').join(' ') + '  +  ' + b + '  =  ' + total;
    problem.picture = step.picture = picture;
  }
  return split ? [step,problem] : [problem];
}

// A transfer problem changes the quantities and the solution. Even when
// a learner brings their own worksheet there is no "original plus one" rule.
export function lesson(skill, plan, task = null) {
  const n = plan.variant, stretch = plan.mode === 'stretch', steps = plan.mode === 'steps';
  const a = 2 + n % (stretch ? 7 : 4);
  const b = 2 + n % (stretch ? 13 : 6);
  const x = (stretch ? 9 : 3) + n % 6;
  const other = x + (n % 2 ? 3 : -2);
  let rounds, solo;
  switch (skill) {
    case 'count': {
      const dots = k => '● '.repeat(k);
      const plus = stretch ? 2 : 1;
      const task = i => {
        const left = 1 + i % (steps ? 2 : 3);
        return {question:dots(left)+'+ '+dots(plus)+'= ?',hint:'count',
          mistake:()=> 'touch',check:v=>v===left+plus};
      };
      rounds = [task(n)];
      solo = task(n+1);
      break;
    }
    case 'subtract': {
      const task = i => {
        const from = (steps ? 10 : stretch ? 21 : 12) + i % 4;
        return { question:from+' − 5 = ?',hint:stretch ? 'subtractBig' : 'subtract',
          mistake:v=>v>from ? 'direction' : 'jumps',check:v=>v===from-5 };
      };
      rounds = [task(n)];
      if (steps) rounds[0].picture = '←   ←   ←   ←   ←';
      solo = task(n+1);
      break;
    }
    case 'groups': {
      const [factor,extra,total] = task || [a,b,a*x+b];
      rounds = groupTask(factor,extra,total,steps || !!task);
      const f = factor === a + 1 ? a + 2 : a + 1;
      const target = rounds.at(-1).check(other) ? x : other;
      solo = groupTask(f,b+1,f*target+b+1,false)[0];
      break;
    }
    case 'brackets': {
      const total = a*(x+b);
      const question = a+' × (? + '+b+') = '+total;
      rounds = [{question,hint:'brackets',check:v => a*(v+b)===total,
        mistake:v => a*v===total ? 'inside' : 'bundle'}];
      if (steps) rounds.unshift({question,hint:'brackets',instruction:'packet',check:v => a*v===total});
      solo = {question:(a+1)+' × (? + '+(b+1)+') = '+((a+1)*(other+b+1)),check:v=>v===other};
      break;
    }
    case 'equation': {
      const k = stretch ? 4 : 2;
      const question = (a+k)+'x + '+b+' = '+k+'x + '+(a*x+b);
      rounds = [{question,hint:'equation',check:v => a*v===a*x,
        mistake:v => v===a*x ? 'share' : 'cancel'}];
      if (steps) rounds.unshift({question,hint:'equation',instruction:'copies',check:v=>v===a});
      solo = {question:(a+k+2)+'x + '+(b+1)+' = '+(k+1)+'x + '+((a+1)*other+b+1),check:v=>v===other};
      break;
    }
    default: throw new Error('Unknown skill');
  }
  return { rounds, solo: {question:solo.question,check:solo.check} };
}
