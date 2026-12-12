import test from 'node:test'
import assert from 'node:assert/strict'
import { wheelGeometry, wheelPick, wheelItemPoint } from '../dist/command-wheel.js'

test('wheel stays inside desktop, portrait and landscape battlefields at every corner',()=>{
  for(const [width,height] of [[1440,938],[390,790],[844,342],[320,514]])for(const anchor of [{x:0,y:0},{x:width,y:height}]){
    const g=wheelGeometry(anchor,width,height)
    assert.ok(g.x-g.radius>=0&&g.x+g.radius<=width)
    assert.ok(g.y-g.radius>=0&&g.y+g.radius<=height)
  }
})

test('wheel center cancels, sectors select and only crossing the outer edge requests a core drag',()=>{
  const g=wheelGeometry({x:300,y:300},800,600)
  assert.equal(wheelPick(g,g,8).kind,'center')
  for(const count of [1,3,4,6,8])for(let index=0;index<count;index++)assert.deepEqual(wheelPick(wheelItemPoint(g,index,count),g,count),{kind:'item',index})
  assert.equal(wheelPick({x:g.x+g.radius,y:g.y},g,8).kind,'item')
  assert.equal(wheelPick({x:g.x+g.radius+1,y:g.y},g,8).kind,'outside')
})
