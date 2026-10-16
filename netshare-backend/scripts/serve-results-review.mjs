// Isolated browser acceptance fixture server. Never uses the application DB.
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/netshare_phase15a_browser_review?replicaSet=netshareLocalRs';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
for (const key of ['PUBLIC_DATA_FETCH_ENABLED','REGIONAL_UPTIME_MONITOR_ENABLED','CONTENT_CHANGE_MONITOR_ENABLED','BROWSER_PAGE_INSPECT_ENABLED']) process.env[key] = 'false';
const [{ default: User }, { default: Wallet }, { default: NodeDevice }, { default: TestingTask }, { default: TaskResult },
  { default: taskRoutes }, { default: authRoutes }, { default: walletRoutes }] = await Promise.all([
  import('../models/User.js'), import('../models/Wallet.js'), import('../models/NodeDevice.js'), import('../models/TestingTask.js'), import('../models/TaskResult.js'),
  import('../routes/taskRoutes.js'), import('../routes/authRoutes.js'), import('../routes/walletRoutes.js'),
]);
await mongoose.connect(process.env.MONGO_URI);
if (!mongoose.connection.name.startsWith('netshare_phase15a_browser_')) throw new Error('Refusing non-test database.');
const password = randomBytes(24).toString('hex');
const suffix = new mongoose.Types.ObjectId();
const user = await User.create({ name: 'DEMO DATA / Review client', email: `results-review-${suffix}@test.invalid`, password: await bcrypt.hash(password, 10), role: 'platform_client', status: 'active', isVerified: true });
const nodeUser = await User.create({ name: 'DEMO DATA / Review node', email: `results-node-${suffix}@test.invalid`, password: await bcrypt.hash(password,10), role:'node_participant',status:'active',isVerified:true });
await Wallet.create({ userId: user._id, balance: 0 });
const node = await NodeDevice.create({ userId: nodeUser._id, deviceName:'DEMO DATA / Offline fixture', region:'Pakistan',status:'inactive' });
const tasks = {};
for (const [name,serviceType,latencies,failed] of [['performance','performance_testing',[122,89,110],false],['accessibility','accessibility_testing',[347],true],['localization','localization_testing',[201],false],['fetch','PUBLIC_DATA_FETCH',[],false]]) {
  const task = await TestingTask.create({ clientId:user._id,assignedNodeId:node._id,targetUrl:`https://example.com/${name}`,targetRegion:'Pakistan',serviceType,executionLimit:latencies.length||1,estimatedCost:12,status:failed?'failed':'settled' });
  tasks[name] = String(task._id);
  const content = '{"region":"PK","available":true}';
  await TaskResult.create({ taskId:task._id,clientId:user._id,nodeUserId:nodeUser._id,nodeId:node._id,serviceType,targetUrl:task.targetUrl,success:!failed,statusCode:failed?503:200,
    resultData:{schemaVersion:2,targetRegion:'Pakistan',nodeRegion:'Pakistan',error:failed?'Sample target returned HTTP 503':null,executions:latencies.map((latencyMs,index)=>({execution:index+1,latencyMs,responseSizeBytes:577,success:!failed,statusCode:failed?503:200,completedAt:new Date().toISOString(),serviceEvidence:name==='localization'?{contentLanguage:'en-PK',htmlLanguage:'en',responseHeaders:{'content-language':'en-PK','content-type':'text/html'}}:null}))},
    ...(name==='fetch'?{publicFetch:{contractVersion:1,content,contentType:'application/json',responseSizeBytes:Buffer.byteLength(content),httpStatus:200,ttfbMs:71,totalTimeMs:109,sourceNodeId:node._id,executedAt:new Date(),finalUrl:task.targetUrl}}:{}) });
}
const app=express();app.use(cors({origin:'http://127.0.0.1:5175'}));app.use(express.json());
app.use('/api/auth',authRoutes);app.use('/api/tasks',taskRoutes);app.use('/api/wallet',walletRoutes);
// This fixture server does not run queues, schedulers, WebRTC or settlement.
app.get('/api/notifications',(_req,res)=>res.json({notifications:[],unreadCount:0}));
app.get('/api/notifications/unread-count',(_req,res)=>res.json({unreadCount:0}));
const server=app.listen(8017,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
const response=await fetch('http://127.0.0.1:8017/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:user.email,password})});
const login=await response.json();if(!response.ok||!login.token)throw new Error('Fixture login failed');
const directory=resolve('../local-backups');await mkdir(directory,{recursive:true});
await writeFile(resolve(directory,'phase15a-review-session.json'),JSON.stringify({token:login.token,user:login.user,tasks,source:'DEMO DATA / isolated test database'}));
console.log('Isolated review API ready on 127.0.0.1:8017. Development fixtures only; all execution flags false.');
let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;await TaskResult.deleteMany({clientId:user._id});await TestingTask.deleteMany({clientId:user._id});await Wallet.deleteMany({userId:user._id});await NodeDevice.deleteOne({_id:node._id});await User.deleteMany({_id:{$in:[user._id,nodeUser._id]}});server.close();await mongoose.disconnect();process.exit(0);};
process.on('SIGTERM',stop);process.on('SIGINT',stop);
