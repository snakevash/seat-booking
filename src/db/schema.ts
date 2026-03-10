import { integer,sqliteTable,text } from 'drizzle-orm/sqlite-core';

export const seats = sqliteTable("seats",{
	seatId: text("seatId").primaryKey(),
	occupant: text("occupant")
});
