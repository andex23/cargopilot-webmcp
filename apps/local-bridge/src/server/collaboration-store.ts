import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { CargoCheckpoint, CargoTask, CargoTaskStatus } from "../shared/types.js";
import { BridgeError } from "./errors.js";

type TaskCreate = Omit<CargoTask, "id" | "status" | "createdAt" | "updatedAt">;
type CheckpointCreate = Omit<CargoCheckpoint, "id" | "createdAt">;

abstract class JsonStore<T extends { id: string; createdAt: string }> {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(
    protected readonly filePath: string,
    protected readonly limit: number,
  ) {}

  protected serialized<R>(operation: () => Promise<R>): Promise<R> {
    const result = this.pending.then(operation, operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  protected async read(): Promise<T[]> {
    try {
      const value = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      return Array.isArray(value) ? value as T[] : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  protected async write(items: T[]) {
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const temporary = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(items.slice(0, this.limit), null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.filePath);
    await chmod(this.filePath, 0o600);
  }
}

const transitions: Record<CargoTaskStatus, CargoTaskStatus[]> = {
  queued: ["working", "failed"],
  working: ["review", "completed", "failed"],
  review: ["working", "completed", "failed"],
  completed: [],
  failed: ["working"],
};

export class TaskStore extends JsonStore<CargoTask> {
  async create(input: TaskCreate) {
    return this.serialized(async () => {
      const now = new Date().toISOString();
      const task: CargoTask = { id: randomUUID(), status: "queued", createdAt: now, updatedAt: now, ...input };
      const items = await this.read();
      await this.write([task, ...items]);
      return task;
    });
  }

  async list(filter: { siteId?: string; pageId?: string; status?: CargoTaskStatus } = {}) {
    const items = await this.serialized(() => this.read());
    return items.filter((task) =>
      (!filter.siteId || task.siteId === filter.siteId) &&
      (!filter.pageId || task.pageId === filter.pageId) &&
      (!filter.status || task.status === filter.status),
    );
  }

  async get(id: string) {
    return (await this.serialized(() => this.read())).find((task) => task.id === id);
  }

  async updateStatus(id: string, status: CargoTaskStatus, result?: string) {
    return this.serialized(async () => {
      const items = await this.read();
      const index = items.findIndex((task) => task.id === id);
      if (index < 0) throw new BridgeError("INVALID_INPUT", "The Cargo task was not found.", "Refresh the task list and use a current task ID.", 404);
      const current = items[index]!;
      if (current.status !== status && !transitions[current.status].includes(status)) {
        throw new BridgeError("INVALID_INPUT", `A ${current.status} task cannot move to ${status}.`, "Use the next valid task state.");
      }
      const updated: CargoTask = {
        ...current,
        status,
        ...(result === undefined ? {} : { result }),
        updatedAt: new Date().toISOString(),
      };
      items[index] = updated;
      await this.write(items);
      return updated;
    });
  }
}

export class CheckpointStore extends JsonStore<CargoCheckpoint> {
  async create(input: CheckpointCreate) {
    return this.serialized(async () => {
      const checkpoint: CargoCheckpoint = { id: randomUUID(), createdAt: new Date().toISOString(), ...input };
      const items = await this.read();
      await this.write([checkpoint, ...items]);
      return checkpoint;
    });
  }

  async list(filter: { siteId?: string; pageId?: string } = {}) {
    const items = await this.serialized(() => this.read());
    return items.filter((checkpoint) =>
      (!filter.siteId || checkpoint.siteId === filter.siteId) &&
      (!filter.pageId || checkpoint.pageId === filter.pageId),
    );
  }

  async get(id: string) {
    return (await this.serialized(() => this.read())).find((checkpoint) => checkpoint.id === id);
  }
}
