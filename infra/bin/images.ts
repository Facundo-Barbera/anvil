import { App } from "aws-cdk-lib";
import { ImagesStack } from "../stacks/images";

new ImagesStack(new App(), "AnvilImages", { env: { region: "us-east-1" } });
