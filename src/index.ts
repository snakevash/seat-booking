import { DurableObject } from 'cloudflare:workers';
import { drizzle, DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { eq, sql } from 'drizzle-orm';

import { seats } from './db/schema';

export class Flight extends DurableObject<Env> {
	sql = this.ctx.storage.sql;
	db: DrizzleSqliteDODatabase<any>;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);

		this.db = drizzle(this.ctx.storage, { logger: true, schema: { seats } });

		this.ctx.blockConcurrencyWhile(async () => {
			await this.initializeSeats();
		});
	}

	private async initializeSeats() {
		const cursor = this.sql.exec(`PRAGMA table_list`);

		if ([...cursor].find((t) => t.name === 'seats')) {
			console.log('Table already exists');
			return;
		}

		const createTableSql = sql`
			CREATE TABLE IF NOT EXISTS seats
			(
				seatId
				TEXT
				PRIMARY
				KEY,
				occupant
				TEXT
			)`;

		this.db.run(createTableSql);

		for (let row = 1; row <= 10; row++) {
			for (let col = 0; col < 6; col++) {
				const seatNumber = `${row}${String.fromCharCode(65 + col)}`;
				console.log('插入一个座位', seatNumber);
				await this.db.insert(seats).values({ seatId: seatNumber, occupant: null });
			}
		}
	}

	async getSeats() {
		let results = await this.db.select({seatNumber:seats.seatId,occupant:seats.occupant}).from(seats);
		console.log('getSeats: ', results);
		return results;
	}

	async assignSeat(seatId: string, occupant: string) {
		let result =await this.db.select({occupant:seats.occupant}).from(seats).where(eq(seats.seatId, seatId));

		console.log('result: book info', result);
		if (!result) {
			return { message: 'Seat not available', status: 400 };
		}
		if (result[0].occupant !== null) {
			return { message: 'Seat not available', status: 400 };
		}

		await this.db.update(seats).set({occupant: null }).where(eq(seats.occupant, occupant));
		await this.db.update(seats).set({ occupant }).where(eq(seats.seatId, seatId));
		await this.broadcastSeats();
		return { message: `Seat ${seatId} booked successfully`, status: 200 };
	}

	private async broadcastSeats() {
		const seatsData = await this.getSeats();
		for (const ws of this
			.ctx
			.getWebSockets()) {
			ws.send(JSON.stringify(seatsData));
		}
	}

	private handleWebSocket(request: Request) {
		console.log('WebSocket connection requested');
		const [client, server] = Object.values(new WebSocketPair());

		this.ctx.acceptWebSocket(server);
		console.log('WebSocket connection established');

		return new Response(null, { status: 101, webSocket: client });
	}

	async fetch(request: Request) {
		return this.handleWebSocket(request);
	}
}

export interface Env {
	FLIGHT: DurableObjectNamespace<Flight>;
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const flightId = url.searchParams.get('flightId');

		if (!flightId) {
			return new Response('Flight ID not found. Provide flightId in the query parameter', { status: 404 });
		}

		const id = env.FLIGHT.idFromName(flightId);
		const stub = env.FLIGHT.get(id);

		if (request.method === 'GET' && url.pathname === '/seats') {
			return new Response(JSON.stringify(await stub.getSeats()), {
				headers: { 'Content-Type': 'application/json' }
			});
		} else if (request.method === 'POST' && url.pathname === '/book-seat') {
			const { seatNumber, name } = (await request.json()) as {
				seatNumber: string;
				name: string;
			};
			const result = await stub.assignSeat(seatNumber, name);
			return new Response(JSON.stringify(result));
		} else if (request.headers.get('Upgrade') === 'websocket') {
			return stub.fetch(request);
		}

		return new Response('Not found', { status: 404 });
	}
} satisfies ExportedHandler<Env>;
