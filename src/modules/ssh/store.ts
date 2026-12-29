import { LazyStore } from "@tauri-apps/plugin-store";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import {
  isSshProfile,
  validEntry,
  type ConnectionProfile,
  type SshProfile,
} from "@/modules/ssh/entryTypes";
import type { Side } from "@/modules/ssh/api";
import type { ConnectionGroup } from "@/modules/ssh/groupPrerequisite";
export type {
  SshProfile,
  ConnectionProfile,
  CodeProfile,
} from "@/modules/ssh/entryTypes";

export type SshGroup = ConnectionGroup;
type Config = { groups: SshGroup[]; profiles: ConnectionProfile[] };
type State = Config & {
  ready: boolean;
  visible: boolean;
  selected: string | null;
  workspaceId: string | null;
  editing: string | "new" | null;
  open: (id?: string) => void;
  hide: () => void;
};
const defaults: Config = {
  groups: [{ id: "default", name: "默认分组" }],
  profiles: [],
};
const disk = new LazyStore("awei-work-ssh.json", {
  defaults: {},
  autoSave: false,
});
let loading: Promise<void> | null = null;
let saving: Promise<void> = Promise.resolve();
type FileDirectories = Partial<Record<Side, string>>;
const directoriesKey = "fileDirectories";
const connectionKey = (profile: SshProfile) =>
  JSON.stringify([profile.id, profile.host, profile.port, profile.username]);

async function readDirectories() {
  return (
    (await disk.get<Record<string, FileDirectories>>(directoriesKey)) ?? {}
  );
}

export async function sshFileDirectories(
  profile: SshProfile,
): Promise<FileDirectories> {
  await saving;
  const saved = (await readDirectories())[connectionKey(profile)];
  return {
    local: typeof saved?.local === "string" ? saved.local : undefined,
    remote: typeof saved?.remote === "string" ? saved.remote : undefined,
  };
}

export function rememberSshDirectory(
  profile: SshProfile,
  side: Side,
  path: string,
): Promise<void> {
  const operation = saving.then(async () => {
    const key = connectionKey(profile);
    const keys = useSsh
      .getState()
      .profiles.filter(isSshProfile)
      .map(connectionKey);
    if (!keys.includes(key)) return;
    const saved = await readDirectories();
    if (saved[key]?.[side] === path) return;
    const directories = Object.fromEntries(
      keys.filter((key) => saved[key]).map((key) => [key, saved[key]]),
    );
    directories[key] = { ...directories[key], [side]: path };
    await disk.set(directoriesKey, directories);
    await disk.save();
  });
  saving = operation.catch(() => {});
  return operation;
}
export const useSsh = create<State>((set) => ({
  ...defaults,
  ready: false,
  visible: false,
  selected: null,
  workspaceId: null,
  editing: null,
  open: (id) =>
    set((state) => ({ visible: true, selected: id ?? state.selected })),
  hide: () => set({ visible: false, workspaceId: null }),
}));

function validConfig(value: unknown): value is Config {
  if (!value || typeof value !== "object") return false;
  const data = value as Config;
  if (
    !Array.isArray(data.groups) ||
    !data.groups.length ||
    data.groups.length > 100 ||
    !Array.isArray(data.profiles) ||
    data.profiles.length > 1000
  )
    return false;
  const id = (value: unknown) =>
    typeof value === "string" && /^[a-zA-Z0-9-]{1,100}$/.test(value);
  const text = (value: unknown) =>
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 256 &&
    !/[\u0000-\u001f]/.test(value);
  return (
    data.groups.every(
      (group) =>
        id(group.id) &&
        text(group.name) &&
        (group.beforeConnectCodeId === undefined ||
          id(group.beforeConnectCodeId)),
    ) &&
    new Set(data.groups.map((group) => group.id)).size === data.groups.length &&
    data.profiles.every(
      (profile) =>
        validEntry(profile) &&
        id(profile.id) &&
        data.groups.some((group) => group.id === profile.groupId) &&
        text(profile.name),
    ) &&
    new Set(data.profiles.map((profile) => profile.id)).size ===
      data.profiles.length
  );
}

export function loadSsh(): Promise<void> {
  if (!loading)
    loading = (async () => {
      const saved = await disk.get<unknown>("connections");
      if (saved !== undefined && saved !== null && !validConfig(saved))
        throw new Error("SSH 配置格式错误，已保留原文件");
      let config = saved ? (saved as Config) : defaults;
      if (
        config.profiles.some(
          (profile) => profile.kind === "web" || profile.kind === "program",
        )
      ) {
        const profiles: ConnectionProfile[] = [];
        for (const profile of config.profiles) {
          profiles.push(
            profile.kind === "web" || profile.kind === "program"
              ? await invoke<ConnectionProfile>("ssh_code_migrate", {
                  entry: profile,
                })
              : profile,
          );
        }
        config = { ...config, profiles };
        if (!validConfig(config))
          throw new Error("动态代码配置转换失败，已保留原配置");
        await disk.set("connections", config);
        await disk.save();
      }
      useSsh.setState({
        ...config,
        ready: true,
      });
    })().catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

export function updateSsh(change: (config: Config) => Config): Promise<void> {
  const operation = saving.then(async () => {
    const { groups, profiles } = useSsh.getState();
    const config = change({ groups, profiles });
    if (!useSsh.getState().ready || !validConfig(config))
      throw new Error("SSH 配置无效");
    for (const group of config.groups) {
      if (
        group.beforeConnectCodeId &&
        profiles.some(
          (profile) =>
            profile.id === group.beforeConnectCodeId && profile.kind === "code",
        ) &&
        !config.profiles.some(
          (profile) =>
            profile.id === group.beforeConnectCodeId && profile.kind === "code",
        )
      )
        throw new Error(`请先修改分组“${group.name}”的前置代码，再删除此连接`);
    }
    await disk.set("connections", config);
    await disk.save();
    useSsh.setState(config);
  });
  saving = operation.catch(() => {});
  return operation;
}

export function moveSshGroup(
  id: string,
  targetId: string,
  after: boolean,
): Promise<void> {
  return updateSsh((config) => {
    const group = config.groups.find((group) => group.id === id);
    if (
      !group ||
      id === targetId ||
      !config.groups.some((group) => group.id === targetId)
    )
      return config;
    const groups = config.groups.filter((group) => group.id !== id);
    const index = groups.findIndex((group) => group.id === targetId);
    groups.splice(index + Number(after), 0, group);
    return { ...config, groups };
  });
}

export function moveSshProfile(
  id: string,
  targetId: string,
  after: boolean,
): Promise<void> {
  return updateSsh((config) => {
    const profile = config.profiles.find((profile) => profile.id === id);
    if (!profile || targetId === id) return config;
    const anchor = config.profiles.find((profile) => profile.id === targetId);
    if (!anchor || anchor.groupId !== profile.groupId)
      throw new Error("目标连接已变更，请重新调整顺序");
    const profiles = config.profiles.filter((profile) => profile.id !== id);
    const index = profiles.findIndex((profile) => profile.id === targetId);
    profiles.splice(index + Number(after), 0, profile);
    return { ...config, profiles };
  });
}

export const saveProfile = (profile: ConnectionProfile, isNew: boolean) =>
  updateSsh((config) => ({
    ...config,
    profiles: isNew
      ? [...config.profiles, profile]
      : config.profiles.map((item) =>
          item.id === profile.id ? profile : item,
        ),
  }));
