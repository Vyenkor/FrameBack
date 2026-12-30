import { reactive } from 'vue'
export const roundWidths = reactive<(number|null)[]>([null,null,null,null,null])
export const minimum = [32,102,128,92,72]
export function roundLayout(width:number) {
  const space=Math.floor(width)-44
  const index=roundWidths[0]??(space<656?36:56)
  const time=roundWidths[1]??(space<656?104:128)
  const elapsed=roundWidths[4]??100
  const tail=Math.max(roundWidths[3]??200,elapsed+minimum[4])
  const fn=roundWidths[2]??Math.max(minimum[2],Math.round((space-index-time-200)*12/23))
  const params=Math.max(minimum[3],space-index-time-tail-fn)
  return [index,time,fn,params,tail-elapsed,elapsed,20]
}
export function changeRoundWidth(i:number,width:number,current:number[]) {
  if (i<3) roundWidths[i]=Math.max(minimum[i],Math.min(1200,Math.round(width)))
  else {
    const delta=Math.round(width)-current[i],elapsed=current[5],tail=current[4]+elapsed
    if(i===4)roundWidths[4]=Math.max(68,Math.min(tail-minimum[4],elapsed-delta))
    else roundWidths[3]=Math.max(elapsed+minimum[4],Math.min(tail+current[3]-minimum[3],tail-delta))
  }
}
