import express from "express";
import { timingSafeEqual } from "node:crypto";
import { CalendarStore } from "./store.js";
import { eventsInRange } from "./model.js";
export function calendarApi(store:CalendarStore,token:string){
 if(token.length<32)throw new Error("Calendar token must be at least 32 characters");
 const router=express.Router();
 router.use((req,res,next)=>{const a=Buffer.from(req.get("authorization")??""),b=Buffer.from("Bearer "+token);res.set("Cache-Control","no-store");if(a.length!==b.length||!timingSafeEqual(a,b)){res.sendStatus(401);return}next()});
 router.use(express.json({limit:"128kb"}));
 router.get("/events",(req,res)=>{try{const events=store.list();const {start,end}=req.query;if(start===undefined&&end===undefined){res.json(events);return}if(typeof start!=="string"||typeof end!=="string"){res.sendStatus(400);return}res.json(eventsInRange(events,start,end))}catch{res.status(400).json({error:"Unable to read events"})}});
 router.post("/generate",(req,res)=>{try{res.json(store.generate(req.body.year,req.body.month))}catch{res.status(400).json({error:"Unable to generate events"})}});
 router.post("/events",(req,res)=>{try{res.status(201).json(store.create(req.body))}catch{res.status(400).json({error:"Unable to create event"})}});
 router.put("/events/:id",(req,res)=>{try{res.json(store.update(req.params.id,req.body))}catch{res.status(400).json({error:"Unable to update event"})}});
 return router;
}
