import dotenv from "dotenv";
import {createServer} from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import {Server} from 'socket.io';
import {SECRET, onError} from './http.js';
import {routes} from './routes.js';

const app = express();
const server = createServer(app);
const io = new Server(server);

io.use((socket, next) => {
  try {
    const {sub} = jwt.verify(socket.handshake.auth.token, SECRET, {algorithms: ['HS256']}) as {sub: string};
    socket.join(`user:${sub}`);
    next();
  } catch {
    next(new Error('Unauthorized'));
  }
});

app.use(helmet(), cors({origin: 'http://localhost:3000'}), express.json({limit: '50kb'}));
app.use('/api', routes(io));
app.use((_req, res) => { res.status(404).json({success: false, message: 'Route not found'}); });
app.use(onError);

await mongoose.connect(process.env.MONGO_URI!);
const port = Number(process.env.PORT ?? 5000);
server.listen(port, () => console.log(`API on http://localhost:${port}`));
dotenv.config();
