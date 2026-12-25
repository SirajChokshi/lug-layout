export function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
}

export async function clearSiteData(factory: IDBFactory): Promise<void> {
  for (const { name } of await factory.databases()) {
    if (name !== undefined && name !== "brr-assets") await deleteDatabase(factory, name);
  }
}
