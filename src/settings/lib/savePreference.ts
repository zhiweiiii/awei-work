import { errorToast } from "@/lib/errorToast";

export function savePreference(operation: Promise<void>): void {
  void operation.catch((error) => errorToast("保存设置失败", error));
}
