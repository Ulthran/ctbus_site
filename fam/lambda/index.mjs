// AWS wiring for the fam service: S3 for files and data, SSM for the app secret, DynamoDB for the access list.
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";
import { createApp } from "./app.mjs";
import { mayAccess } from "./lib.mjs";

const BUCKET = process.env.BUCKET;
const TABLE = process.env.ACCESS_TABLE || "ctbus-auth-access";
const SECRET_PARAM = process.env.SECRET_PARAM || "/ctbus-auth/apps/fam/secret";
const ORIGIN = process.env.ORIGIN || "https://fam.charliebushman.com";
const AUTH_ORIGIN =
  process.env.AUTH_ORIGIN || "https://auth.charliebushman.com";

const s3 = new S3Client({});
const ssm = new SSMClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const store = {
  async get(key) {
    try {
      const r = await s3.send(
        new GetObjectCommand({ Bucket: BUCKET, Key: key })
      );
      return {
        body: Buffer.from(await r.Body.transformToByteArray()),
        contentType: r.ContentType,
      };
    } catch (e) {
      if (e.name === "NoSuchKey") return null;
      throw e;
    }
  },
  async put(key, body, contentType) {
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
  },
  async delete(key) {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
  },
  async list(prefix) {
    const out = [];
    let token;
    do {
      const r = await s3.send(
        new ListObjectsV2Command({
          Bucket: BUCKET,
          Prefix: prefix,
          ContinuationToken: token,
        })
      );
      for (const o of r.Contents || []) out.push({ key: o.Key, size: o.Size });
      token = r.NextContinuationToken;
    } while (token);
    return out;
  },
};

async function isAllowed(email) {
  const r = await ddb.send(
    new GetCommand({
      TableName: TABLE,
      Key: { email: String(email).toLowerCase() },
    })
  );
  return mayAccess(
    r.Item?.apps instanceof Set ? [...r.Item.apps] : r.Item?.apps,
    "fam"
  );
}

let app;
let appExpires = 0;
async function load() {
  // Re-read the secret every 5 minutes so a rotation is picked up without a deploy.
  if (app && Date.now() < appExpires) return app;
  const secret = (
    await ssm.send(
      new GetParameterCommand({ Name: SECRET_PARAM, WithDecryption: true })
    )
  ).Parameter.Value;
  app = createApp({
    store,
    secret,
    isAllowed,
    origin: ORIGIN,
    authOrigin: AUTH_ORIGIN,
  });
  appExpires = Date.now() + 5 * 60 * 1000;
  return app;
}

export async function handler(event) {
  try {
    return await (await load()).handle(event);
  } catch (e) {
    console.error(e);
    return {
      statusCode: 500,
      headers: { "content-type": "text/plain" },
      body: "server error",
    };
  }
}
