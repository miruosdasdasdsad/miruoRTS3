// Screen-space geometry is shared by mouse, touch and the rendered wheel.
export function wheelGeometry(anchor,width,height){
  const radius=Math.min(156,Math.min((width-20)/2,(height-60)/2))
  const bound=(value,size,padding=8)=>Math.max(radius+8,Math.min(size-radius-padding,value))
  return {x:bound(anchor.x,width),y:bound(anchor.y,height,42),radius,inner:radius*.35}
}
export function wheelItemPoint(g,index,count){
  const angle=-Math.PI/2+index*Math.PI*2/count
  return {x:g.x+Math.cos(angle)*g.radius*.71,y:g.y+Math.sin(angle)*g.radius*.71}
}
export function wheelPick(point,g,count){
  const dx=point.x-g.x,dy=point.y-g.y,distance=Math.hypot(dx,dy)
  if(distance>g.radius)return {kind:'outside'}
  if(distance<g.inner||!count)return {kind:'center'}
  const turn=Math.PI*2,angle=(Math.atan2(dy,dx)+Math.PI/2+turn)%turn
  return {kind:'item',index:Math.floor((angle+Math.PI/count)/(turn/count))%count}
}
