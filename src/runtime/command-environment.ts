/** 任务 Shell 和项目进程共用同一份白名单，独立任务无需加载项目扩展。 */
export function commandEnvironment() {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "windir", "ComSpec", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  // Windows 的子进程会自动补回这些缺省项，必须显式置空才能隔离宿主账户信息。
  if (process.platform === "win32") {
    for (const key of ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME", "USERPROFILE"]) {
      env[key] = "";
    }
  }
  return Object.freeze(env);
}
