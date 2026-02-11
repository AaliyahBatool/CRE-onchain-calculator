import {
  CronCapability, 
  HTTPClient,
  EVMClient,
  handler,
  Runner, 
  consensusMedianAggregation,
  type Runtime,
  type NodeRuntime,
  getNetwork,
  LAST_FINALIZED_BLOCK_NUMBER,
  encodeCallMsg,
  bytesToHex
} from "@chainlink/cre-sdk";
import { encodeFunctionData, decodeFunctionResult, zeroAddress} from "viem"
import { Storage } from "../contracts/abi"

type EvmConfig = {
  storageAddress: string
  chainName: string
}

type Config = {
  schedule: string
  apiUrl: string
  evms: EvmConfig[]
};


type MyResult = {
  finalResult: bigint;
}

const initWorkflow = (config: Config) => {
  const cron = new CronCapability()

  return [handler(cron.trigger({schedule: config.schedule}), onCronTrigger)]
}

const fetchMathResult = (nodeRuntime: NodeRuntime<Config>): bigint => {
  const httpClient = new HTTPClient()

  const req = {
    url: nodeRuntime.config.apiUrl,
    method: "GET" as const
  }

  const resp = httpClient.sendRequest(nodeRuntime, req).result()

  const bodyText = new TextDecoder().decode(resp.body)
  const val = BigInt(bodyText.trim())

  return val
}

const onCronTrigger = (runtime: Runtime<Config>): MyResult => {
  runtime.log("Hello, Calculator! Workflow triggered.");
  const offchainValue = runtime.runInNodeMode(fetchMathResult, consensusMedianAggregation())().result()

  runtime.log(`Successful fetched offchain value: ${offchainValue}`)

  const EvmConfig = runtime.config.evms[0]

  const network = getNetwork({
    chainFamily: "evm",
    chainSelectorName: EvmConfig.chainName,
    isTestnet: true,
  })
  if(!network){
    throw new Error(`Unknown chain name: ${EvmConfig.chainName}`)
  }

  const evmClient = new EVMClient(network.chainSelector.selector)

  const callData = encodeFunctionData({
    abi: Storage,
    functionName: "get"
  })

  const contractCall = evmClient.callContract(runtime, {
    call: encodeCallMsg({
      from: zeroAddress,
      to: EvmConfig.storageAddress as `0x${string}`,
      data: callData,
    }),
    blockNumber: LAST_FINALIZED_BLOCK_NUMBER,
  })
  .result()

  const onchainValue = decodeFunctionResult({
    abi: Storage,
    functionName: "get",
    data: bytesToHex(contractCall.data)
  }) as bigint

  runtime.log(`Successfully read onchain value: ${onchainValue}`)

  const finalResult = onchainValue + offchainValue
  runtime.log(`Final calculated result: ${finalResult}`)
  return {
    finalResult
  }
};

export async function main() {
  const runner = await Runner.newRunner<Config>();
  await runner.run(initWorkflow);
}