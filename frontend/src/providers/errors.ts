import { DisplayableError } from "../ui/ConfirmModal";

// The screen asked for a provider the gateway doesn't know.
export class ProviderNotFoundError extends DisplayableError {
  constructor(id: string) {
    super(`There is no API provider "${id}".`);
    this.name = "ProviderNotFoundError";
  }
}
