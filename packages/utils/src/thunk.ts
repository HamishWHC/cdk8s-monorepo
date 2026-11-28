import type { Awaitable } from "./awaitable";

export type Thunk<Ctx, T> = T | ((ctx: Ctx) => Awaitable<T>);

function isThunkFunction<Ctx, T>(thunk: Thunk<Ctx, T>): thunk is (ctx: Ctx) => Awaitable<T> {
	return typeof thunk === "function";
}

export async function resolveThunk<Ctx, T>(thunk: Thunk<Ctx, T>, ctx: Ctx): Promise<T> {
	if (isThunkFunction(thunk)) {
		return await thunk(ctx);
	}
	return thunk;
}
