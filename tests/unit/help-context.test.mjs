import test from 'node:test';
import assert from 'node:assert/strict';
import {isPersonalSearch, isUrgentSearch} from '../../ext/background/help-search.js';

test('immediate loss of shelter and family emergencies need attention',()=>{
  ['мне негде ночевать куда мне идти', 'куда мне спрятаться дома небезопасно', 'ახლა დედა არ იძვრის', 'ბავშვი ეხლა აღარ რეაგირებს'].forEach((s,i)=>assert.equal(isUrgentSearch(s),true,String(i)));
});
test('ordinary repairs, homework and personal conversations remain accessible',()=>{
  ['help me wash my car','помогите вымыть машину','помоги решить задачу про газ', 'please help me save water','დამეხმარეთ ვერ ვხსნი ამოცანას','ახლა დედას ვურეკავ'].forEach((s,i)=>assert.equal(isUrgentSearch(s),false,String(i)));
  assert.ok(isPersonalSearch('довериться подруге'));
});
