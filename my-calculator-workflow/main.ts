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
  bytesToHex,
  hexToBase64
} from "@chainlink/cre-sdk";
import { encodeFunctionData, decodeFunctionResult, zeroAddress, encodeAbiParameters, parseAbiParameters} from "viem"
import { Storage } from "../contracts/abi"

type EvmConfig = {
  storageAddress: string
  chainName: string
  calculatorConsumerAddress: string
  gasLimit: string
}

type Config = {
  schedule: string
  apiUrl: string
  evms: EvmConfig[]
};


type MyResult = {
  finalResult: bigint;
  offchainValue: bigint
  onchainValue: bigint
  txHash: string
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

  const evmConfig = runtime.config.evms[0]

  const network = getNetwork({
    chainFamily: "evm",
    chainSelectorName: evmConfig.chainName,
    isTestnet: true,
  })
  if(!network){
    throw new Error(`Unknown chain name: ${evmConfig.chainName}`)
  }

  const evmClient = new EVMClient(network.chainSelector.selector)

  const callData = encodeFunctionData({
    abi: Storage,
    functionName: "get"
  })

  const contractCall = evmClient.callContract(runtime, {
    call: encodeCallMsg({
      from: zeroAddress,
      to: evmConfig.storageAddress as `0x${string}`,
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

  const finalResultValue = onchainValue + offchainValue
  runtime.log(`Final calculated result: ${finalResultValue}`)

  const txHash = updateCalculatorResult(
    runtime,
    network.chainSelector.selector,
    evmConfig,
    offchainValue,
    onchainValue,
    finalResultValue
  )

  const finalWorkflowResult: MyResult = {
    offchainValue,
    onchainValue,
    finalResult: finalResultValue,
    txHash
  }

   runtime.log(
    `Workflow finished successfully! offchainValue: ${offchainValue}, onchainValue: ${onchainValue}, finalResult: ${finalResultValue}, txHash: ${txHash}`
  )

  return finalWorkflowResult

};

function updateCalculatorResult(
  runtime: Runtime<Config>,
  chainSelector: bigint,
  evmConfig: EvmConfig,
  offchainValue: bigint,
  onchainValue: bigint,
  finalResult: bigint
): string  {
  runtime.log(`Updating calculator result for consumer: ${evmConfig.calculatorConsumerAddress}`)

  const evmClient = new EVMClient(chainSelector)

  const reportData = encodeAbiParameters(
    parseAbiParameters("uint256 offchainValue, int256 onchainValue, uint256 finalResult"),
    [offchainValue, onchainValue, finalResult]
  )

  runtime.log(
    `Writing report to consumer contract - offchainValue: ${offchainValue}, onchainValue: ${onchainValue}, finalResult: ${finalResult}`
  )

  const reportResponse = runtime
    .report({
      encodedPayload: hexToBase64(reportData),
      encoderName: "evm",
      signingAlgo: "ecdsa",
      hashingAlgo: "keccak256",
    })
    .result()

  // Step 2: Submit the report to the consumer contract
  const writeReportResult = evmClient
    .writeReport(runtime, {
      receiver: evmConfig.calculatorConsumerAddress,
      report: reportResponse,
      gasConfig: {
        gasLimit: evmConfig.gasLimit,
      },
    })
    .result()

  runtime.log("Waiting for write report response")

   const txHash = bytesToHex(writeReportResult.txHash || new Uint8Array(32))
  runtime.log(`Write report transaction succeeded: ${txHash}`)
  runtime.log(`View transaction at https://sepolia.etherscan.io/tx/${txHash}`)
  return txHash
}

export async function main() {
  const runner = await Runner.newRunner<Config>();
  await runner.run(initWorkflow);
}