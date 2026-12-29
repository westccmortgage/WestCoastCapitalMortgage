export const version='WCCM-MLO-2026-12-28-v1'
export const policy='Cancel any time before the next charge to stop renewal. Access continues through the paid period while you remain eligible. Voluntary cancellation has no prorated refund except as required by law. WCCM refunds incorrect or duplicate charges and charges made after timely cancellation.'
export function wording(codes,cents,renewal,founding){
 if(!Array.isArray(codes)||!codes.length||new Set(codes).size!==codes.length||!codes.every(s=>['CA','FL','TX'].includes(s))||
 typeof founding!=='boolean'||cents!==(founding?9900:19900)+(codes.length-1)*5000||!Number.isSafeInteger(renewal)||renewal<=0)throw Error('invalid terms')
 return 'I accept '+version+' for '+codes.join(', ')+'. After NMLS verification and manual approval, I authorize West Coast Capital Mortgage Inc. to charge USD $'+cents/100+' at PayPal confirmation and monthly thereafter until canceled. Estimated next charge: '+new Date(renewal*1000).toISOString()+'. '+policy+' Cancel in Manage membership or email westccmortgage@gmail.com. Membership only. No processing or funded-file charge.'+(founding?' My founding rate ends when continuous membership ends.':'')
}
