import type { Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../db.js';
import { HttpError } from '../../lib/errors.js';
import { lockEvent } from '../../lib/hostedEvents/guests.js';
import { readToken } from '../../lib/hostedEvents/links.js';
import type { EventRequest } from './manage.js';

const slot = z.object({
  title:z.string().trim().min(2).max(100),
  kind:z.enum(['workshop','mentoring','milestone','demo','retry','awards','review']),
  starts_at:z.string().datetime(), ends_at:z.string().datetime(),
  capacity:z.number().int().min(1).max(10000)
}).refine(v=>Date.parse(v.starts_at)<Date.parse(v.ends_at),'Choose an end after the start.');
export const hostAction = z.discriminatedUnion('action',[
  z.object({action:z.literal('schedule'),slots:z.array(slot).min(1).max(52)}),
  z.object({action:z.literal('remove'),id:z.string().uuid()}),
  z.object({action:z.literal('respond'),id:z.string().uuid(),version:z.string().datetime(),reply:z.string().trim().min(1).max(1000)}),
  z.object({action:z.literal('vote'),id:z.string().uuid(),version:z.string().datetime(),ratings:z.array(z.number().int().min(1).max(5)).length(3).nullable()})
]);
export const ticketAction = z.discriminatedUnion('action',[
  z.object({action:z.literal('book'),id:z.string().uuid(),join:z.boolean()}),
  z.object({action:z.literal('journal'),attempt:z.string().trim().max(1000),turning_point:z.string().trim().max(1000),
    fallback:z.union([z.literal(''),z.string().url().startsWith('https://').max(2000)]),help:z.string().trim().max(500),version:z.string().datetime().nullable()})
]);
function conflict(message:string):never {throw new HttpError(409,'PROGRAM_CONFLICT',message);}
export async function hostProgram(req:EventRequest,res:Response) {
  const event_id=req.event!.id;
  const judge=req.userId!;
  if(req.method==='POST'){
    const b=req.body as z.infer<typeof hostAction>;
    await prisma.$transaction(async tx=>{
      await lockEvent(tx,event_id);
      if(b.action==='schedule'){
        if(b.slots.some(s=>Date.parse(s.starts_at)<=Date.now())) conflict('Sessions must start in the future.');
        const existing=await tx.programSlot.findMany({where:{event_id}});
        const seen=new Set(existing.map(s=>s.title.toLowerCase()+s.starts_at.toISOString()));
        const additions=b.slots.map(s=>({...s,event_id,starts_at:new Date(s.starts_at),ends_at:new Date(s.ends_at)}));
        for(const s of additions){
          const key=s.title.toLowerCase()+s.starts_at.toISOString();
          if(seen.has(key)) conflict('This session already exists.');
          seen.add(key);
        }
        await tx.programSlot.createMany({data:additions});
      } else if(b.action==='remove'){
        const removed=await tx.programSlot.deleteMany({where:{id:b.id,event_id,starts_at:{gt:new Date()},bookings:{none:{}}}});
        if(!removed.count) conflict('Only empty future sessions can be removed.');
      } else if(b.action==='respond'){
        const reviewed=await tx.panelVote.findFirst({where:{judge,recused:false,submission:{event_id,guest_id:b.id}}});
        if(reviewed) conflict('You already scored this project. Ask another mentor to respond.');
        const saved=await tx.builderJournal.updateMany({where:{guest_id:b.id,guest:{event_id,status:'approved'},updated_at:new Date(b.version),help:{not:''},OR:[{mentor:null},{mentor:judge}]},data:{reply:b.reply,mentor:judge}});
        if(!saved.count) conflict('Request changed or already assigned. Refresh the queue.');
      } else {
        const version=new Date(b.version);
        const submission=await tx.challengeSubmission.findFirst({where:{id:b.id,event_id,updated_at:version,guest:{status:'approved'}},include:{guest:{include:{journal:true}}}});
        if(!submission) conflict('Submission changed. Refresh before reviewing.');
        if(b.ratings && submission.guest.journal?.mentor===judge) conflict('Please recuse yourself from a project you mentored.');
        const saved=await tx.panelVote.createMany({skipDuplicates:true,data:[{submission_id:b.id,version,judge,ratings:b.ratings??[],recused:b.ratings===null}]});
        if(!saved.count) conflict('Your decision is locked for this version.');
      }
    });
  }
  const slots=await prisma.programSlot.findMany({where:{event_id},orderBy:{starts_at:'asc'},include:{bookings:{select:{guest:{select:{full_name:true}}}}}});
  const journals=await prisma.builderJournal.findMany({where:{guest:{event_id,status:'approved'}},include:{guest:{select:{full_name:true}}},orderBy:{updated_at:'asc'}});
  const entries=await prisma.challengeSubmission.findMany({where:{event_id,guest:{status:'approved'}},select:{id:true,updated_at:true,votes:true}});
  res.json({slots,journals:journals.map(({mentor,...j})=>({...j,assigned:!!mentor && mentor!==judge})),entries:entries.map(s=>{
    const votes=s.votes.filter(v=>+v.version===+s.updated_at);
    const mine=votes.find(v=>v.judge===judge);
    return {id:s.id,version:s.updated_at,mine:mine?(mine.recused?'recused':'locked'):null,
      ratings:mine?votes.filter(v=>!v.recused).map(v=>v.ratings):[],recusals:votes.filter(v=>v.recused).length};
  })});
}

export async function ticketProgram(req:Request,res:Response) {
  const guest_id=readToken('ticket',String(req.params.token));
  const data=await prisma.$transaction(async tx=>{
    const ref=await tx.eventGuest.findUnique({where:{id:guest_id},select:{event_id:true}});
    if(!ref) throw new HttpError(404,'NOT_FOUND','Ticket not found.');
    const {event_id}=ref;
    if(req.method==='POST') await lockEvent(tx,event_id);
    const g=await tx.eventGuest.findUniqueOrThrow({where:{id:guest_id},include:{event:true,journal:true}});
    if(g.status!=='approved'||g.event.status!=='published'||(g.event.audience==='teenovators' && !await tx.user.findFirst({where:{email:{equals:g.email,mode:'insensitive'},email_verified:true,membership_status:{in:['active','onboarding']}},select:{id:true}})))
      throw new HttpError(403,'NOT_APPROVED','An eligible confirmed ticket is required.');
    if(req.method==='POST'){
      const b=req.body as z.infer<typeof ticketAction>;
      if(b.action==='book'){
        const target=await tx.programSlot.findFirst({where:{id:b.id,event_id},include:{bookings:true}});
        if(!target||target.starts_at<=new Date()) conflict('Session unavailable.');
        if(!b.join) await tx.slotBooking.deleteMany({where:{slot_id:b.id,guest_id}});
        else if(!target.bookings.some(r=>r.guest_id===guest_id)){
          if(target.bookings.length>=target.capacity) conflict('Session is full.');
          if(await tx.slotBooking.findFirst({where:{guest_id,slot:{starts_at:{lt:target.ends_at},ends_at:{gt:target.starts_at}}}})) conflict('This overlaps another reservation.');
          await tx.slotBooking.create({data:{guest_id,slot_id:b.id}});
        }
      } else {
        if(g.event.kind!=='challenge'||(g.event.launch_locked && g.event.starts_at>new Date())||!g.event.submission_deadline||g.event.submission_deadline<=new Date()) conflict('Journal editing is closed.');
        if((g.journal?.updated_at.toISOString()??null)!==b.version) conflict('Another tab or mentor updated your journal. Refresh before editing.');
        const fields={attempt:b.attempt,turning_point:b.turning_point,fallback:b.fallback,help:b.help,...(b.help!==g.journal?.help && {reply:''})};
        await tx.builderJournal.upsert({where:{guest_id},create:{guest_id,...fields},update:fields});
      }
    }
    const slots=await tx.programSlot.findMany({where:{event_id},orderBy:{starts_at:'asc'},include:{bookings:{select:{guest_id:true}}}});
    const journal=await tx.builderJournal.findUnique({where:{guest_id},select:{attempt:true,turning_point:true,help:true,reply:true,fallback:true,updated_at:true}});
    return {journal,slots:slots.map(({bookings,...s})=>({...s,remaining:s.capacity-bookings.length,joined:bookings.some(b=>b.guest_id===guest_id)}))};
  });
  res.json(data);
}
