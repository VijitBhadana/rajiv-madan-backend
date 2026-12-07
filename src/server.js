import { config, warnAboutConfig } from "./config.js";
import { app } from "./app.js";

warnAboutConfig();

app.listen(config.port, () => {
  console.log(`Booking API running on http://localhost:${config.port}`);
});
