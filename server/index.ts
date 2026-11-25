import express, { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';
import { swaggerUi, specs } from './config/swagger';
import { setupSocket } from './socket';

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// Setup Socket.io events
setupSocket(io);

const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

import userRoutes from './routes/users';
import routesRouter from './routes/routes';
import rideRoutes from './routes/rides';
import sharedAutoRoutes from './routes/sharedAutos';
import incidentRoutes from './routes/incidents';
import sharedAutoV2Routes from './routes/sharedAutoV2';
import poolRidesRoutes from './routes/poolRides';
import feedbackRoutes from './routes/feedback';

// Swagger Documentation
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(specs));

app.use('/api/users', userRoutes);
app.use('/api/routes', routesRouter);
app.use('/api/rides', rideRoutes);
app.use('/api/shared-autos', sharedAutoRoutes);
app.use('/api/incidents', incidentRoutes);
app.use('/api/shared-autos/v2', sharedAutoV2Routes);
app.use('/api/pool-rides', poolRidesRoutes);
app.use('/api/feedback', feedbackRoutes);

app.get('/', (req: Request, res: Response) => {
  res.send('Last Mile Connectivity API is running');
});

app.get('/health', (req: Request, res: Response) => {
  const dbUp = mongoose.connection.readyState === 1;
  res.status(dbUp ? 200 : 503).json({ status: dbUp ? 'ok' : 'degraded', db: dbUp ? 'connected' : 'disconnected' });
});

// Central error handler — Clerk throws "Unauthenticated" for missing/invalid tokens.
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  if (err?.message === 'Unauthenticated') {
    return res.status(401).json({ error: 'Unauthenticated' });
  }
  console.error(err);
  res.status(err?.status || 500).json({ error: err?.message || 'Internal Server Error' });
});

mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/safarlink')
  .then(() => console.log('MongoDB connected'))
  .catch((err) => console.log('MongoDB connection error:', err));

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Swagger docs available at http://localhost:${PORT}/api-docs`);
});
