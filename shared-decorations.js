/* A derived viewport: source identities are never replaced by display numbers. */
window.sharedDecorations = (() => {
    const id = 'ozdoby2026W';
    const sources = Object.freeze(['ozdoby2026','ozdoby22026','ozdoby32026']);
    const sourceKey = (category, pointId) => `${category}:${pointId}`;
    const radiusSquared = 9;
    function merge(records, ownGroup = null) {
        const clusters = [], bySource = new Map(), byNumber = new Map();
        const ordered = ownGroup ? [ownGroup,...sources.filter(id=>id!==ownGroup)] : sources;
        for (const category of ordered) {
            const points = (records.get(category)?.points ?? []).map((p,i)=>({...p,id:p.id??i+1}));
            points.sort((a,b)=>(a.displayId??a.id)-(b.displayId??b.id) || a.id-b.id);
            for (const point of points) {
                const member = {category,point};
                let match, best = Infinity;
                for (const cluster of clusters) {
                    if (cluster.some(row=>row.category===category)) continue;
                    const max = Math.max(...cluster.map(({point:p})=>(point.x-p.x)**2+(point.y-p.y)**2));
                    if (max<=radiusSquared && max<best) { match=cluster; best=max; }
                }
                if (match) match.push(member); else clusters.push([member]);
            }
        }
        const ownNumbers = new Set(clusters.flatMap(([entry])=>entry.category===ownGroup?[Number(entry.point.displayId??entry.point.id)]:[]));
        let nextForeign=200;
        const points = clusters.map(cluster=>{
            const {category,point}=cluster[0];
            let number=Number(point.displayId??point.id);
            if (category!==ownGroup) {
                while (ownNumbers.has(nextForeign)) nextForeign++;
                number=nextForeign++;
            }
            const rendered={...point,id:number,displayId:number,sourceId:String(point.id),sourceCategory:category};
            for (const member of cluster) bySource.set(sourceKey(member.category,member.point.id),rendered);
            byNumber.set(String(number),rendered);
            return rendered;
        });
        return {points,bySource,byNumber};
    }
    function writeQueue(wait = ms => new Promise(resolve=>setTimeout(resolve,ms)), now = Date.now) {
        let tail=Promise.resolve(), lastStart=-Infinity;
        return task=>{
            const job=tail.then(async()=>{
                const delay=lastStart+1200-now();
                if (delay>0) await wait(delay);
                lastStart=now();
                return task();
            });
            tail=job.catch(()=>{});
            return job;
        };
    }
    return {id,sources,sourceKey,merge,writeQueue};
})();
