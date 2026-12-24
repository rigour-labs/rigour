/** Files that hold credentials by their name: environment files, keys, logins. Never sent to a model, never kept. */
const SECRET_FILE = /(^|\/)(\.env(\..*)?|\.envrc|.*\.(pem|key|p12|pfx)|id_[a-z0-9]+|\.npmrc|\.netrc|credentials(\.json)?)$/i;

export const isSecretFile = (file: string): boolean => SECRET_FILE.test(file.replace(/\\/g, '/'));
