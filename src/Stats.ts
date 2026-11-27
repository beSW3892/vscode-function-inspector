export interface FileStats
{
    functions: number;
    lines: number;
    functionLines: number;
    symbolsProvided: boolean;
}

export interface WorkspaceStats
{
    files: number;
    functions: number;
    lines: number;
    functionLines: number;
}