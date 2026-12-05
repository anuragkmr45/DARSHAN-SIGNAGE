import { describe, expect, it } from 'vitest';
import { narrowAuthoringOwnership } from './authoring-ownership';
describe('explicit authoring ownership narrowing',()=>{
 it('only narrows organization drafts and retains already narrower defaults',()=>{
  expect(narrowAuthoringOwnership({owner_scope:'ORGANIZATION',owner_department_id:null},{id:'child',owner_scope:'DEPARTMENT',owner_department_id:'B'})).toEqual({owner_scope:'DEPARTMENT',owner_department_id:'B'});
  expect(narrowAuthoringOwnership({owner_scope:'DEPARTMENT',owner_department_id:'A'},{id:'shared',owner_scope:'ORGANIZATION'})).toEqual({owner_scope:'DEPARTMENT',owner_department_id:'A'});
  expect(narrowAuthoringOwnership({owner_scope:'RESTRICTED',owner_department_id:null},{id:'shared',owner_scope:'ORGANIZATION'})).toEqual({owner_scope:'RESTRICTED',owner_department_id:null});
 });
 it('never silently moves a scoped author into another department or unreadable restricted scope',()=>{
  expect(()=>narrowAuthoringOwnership({owner_scope:'DEPARTMENT',owner_department_id:'A'},{id:'foreign',owner_scope:'DEPARTMENT',owner_department_id:'B'})).toThrow('outside');
  expect(()=>narrowAuthoringOwnership({owner_scope:'DEPARTMENT',owner_department_id:'A'},{id:'private',owner_scope:'RESTRICTED'})).toThrow('outside');
 });
});
